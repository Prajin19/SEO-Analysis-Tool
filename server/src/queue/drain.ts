import type { Queue, Worker } from 'bullmq';

/**
 * Runs a queue's worker only until the queue is empty, for hosts that stop the process when no
 * request is being handled (Vercel; decision 029).
 *
 * - **Same queue, same worker:** job ids, retries, leases and limits are unchanged. Only the
 *   worker's lifetime differs: it opens when there is work and closes when there is none.
 * - **Waits for retries:** a job waiting out its backoff counts as work, so a temporary error is
 *   retried now rather than at the next request.
 * - **Time budget:** the host cuts a request off after 300 s. A run stops at its budget; jobs left
 *   over stay in Redis for the next run (another request, or the daily schedule).
 * - **One run at a time:** a call during a run gets a *new* run after it, because the current one
 *   may already have seen the queue empty. Several such calls share that next run, so a caller
 *   waits for two runs at most.
 */

/** Two runs plus a scan (about 45 s at worst) fit in Vercel's 300 s. */
export const DRAIN_BUDGET_MS = 115_000;
const DRAIN_POLL_MS = 1_000;
/** How long a job still active at the end of the budget may take to finish. */
const DRAIN_GRACE_MS = 10_000;

export interface DrainerOptions {
  queue: Pick<Queue, 'getJobCounts'>;
  openWorker: () => Worker;
  log: (message: string) => void;
  /** Overrides for tests. */
  budgetMs?: number;
  pollMs?: number;
  graceMs?: number;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createDrainer({
  queue,
  openWorker,
  log,
  budgetMs = DRAIN_BUDGET_MS,
  pollMs = DRAIN_POLL_MS,
  graceMs = DRAIN_GRACE_MS,
}: DrainerOptions): () => Promise<void> {
  async function jobsLeft(): Promise<number> {
    const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'prioritized');
    return Object.values(counts).reduce((sum, count) => sum + count, 0);
  }

  async function run(): Promise<void> {
    if ((await jobsLeft()) === 0) return;
    const deadline = Date.now() + budgetMs;
    const worker = openWorker();
    try {
      await worker.waitUntilReady();
      let left = await jobsLeft();
      while (left > 0 && Date.now() < deadline) {
        await sleep(pollMs);
        left = await jobsLeft();
      }
      if (left > 0) log(`${worker.name}: ${left} job(s) left for the next run`);
    } finally {
      // pause(false) resolves once active jobs finish; past the grace, close(true) cuts them off
      // and BullMQ's stalled-job check puts them back in the queue.
      let timer: NodeJS.Timeout | undefined;
      const finished = await Promise.race([
        worker.pause(false).then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), graceMs);
        }),
      ]).catch(() => false);
      clearTimeout(timer);
      await worker.close(!finished);
    }
  }

  let current: Promise<void> | undefined;
  let next: Promise<void> | undefined;

  function start(): Promise<void> {
    const started = run().finally(() => {
      if (current === started) current = undefined;
    });
    current = started;
    return started;
  }

  return () => {
    if (!current) return start();
    return (next ??= current
      .catch(() => {}) // the failed run already reported to its own caller
      .then(() => {
        next = undefined;
        return start();
      }));
  };
}
