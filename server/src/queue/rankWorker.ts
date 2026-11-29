import { UnrecoverableError, Worker, type Job, type WorkerOptions } from 'bullmq';
import type { Redis } from 'ioredis';
import { findAppError } from '../lib/errors.js';
import { describeError } from '../lib/redact.js';
import {
  isRetryable,
  parseRankJob,
  processRankRun,
  type RankRunDeps,
  type RankRunOutcome,
} from '../rank/processRankRun.js';
import { rankRunIds } from '../rank/slots.js';
import { RANK_JOB, RANK_JOB_ATTEMPTS, RANK_QUEUE_NAME, TICK_JOB } from './rankQueue.js';

/**
 * The BullMQ worker: a thin adapter around `processRankRun` (which holds all the rules) and
 * the tick.
 *
 * - **Retry decision:** errors that `isRetryable()` marks as permanent (an invalid job, a bad
 *   API key, no credits…) are rethrown as BullMQ's `UnrecoverableError`, so BullMQ fails the
 *   job at once instead of spending the remaining attempts. Others are rethrown as they are,
 *   and BullMQ retries them with the queue's backoff (30 s, then 60 s).
 * - **Job id check:** a rank job's id must be the deterministic `rank-{keywordId}-{slot}` for
 *   its data, otherwise the dedupe guarantee wouldn't hold; a mismatch is not retried.
 * - **Limits:** concurrency 2 and at most 1 job every 2 s across the worker, which keeps
 *   Serper calls slow and steady. `drainDelay` 30 s: when the queue is empty, the worker
 *   waits 30 s per Redis poll instead of 5 s, which saves commands on Upstash's free tier.
 * - **Connection:** the worker gets its own Redis connection (BullMQ blocks on it while
 *   waiting for jobs), separate from the queue's.
 */

export const RANK_WORKER_DEFAULTS = {
  concurrency: 2,
  limiter: { max: 1, duration: 2_000 },
  drainDelay: 30,
} satisfies Partial<WorkerOptions>;

export interface RankJobHandlerDeps {
  run: RankRunDeps;
  /** One tick: enqueue the current slot for every due keyword. Returns how many were due. */
  enqueue: () => Promise<number>;
  log: (message: string) => void;
}

type RankWorkerJob = Pick<Job, 'id' | 'name' | 'data' | 'attemptsMade'>;

/** BullMQ's "do not retry" error, with a safe message (code + message; never secrets). */
function unrecoverable(err: unknown): UnrecoverableError {
  const appError = findAppError(err);
  const message = appError ? `${appError.code}: ${appError.message}` : describeError(err);
  return new UnrecoverableError(message);
}

/** What the worker runs for each job. Exported so its decisions can be tested without Redis. */
export async function handleRankJob(
  job: RankWorkerJob,
  deps: RankJobHandlerDeps,
): Promise<RankRunOutcome | { due: number }> {
  if (job.name === TICK_JOB) {
    const due = await deps.enqueue();
    if (due > 0) deps.log(`Rank tick: ${due} keyword(s) due`);
    return { due };
  }
  if (job.name !== RANK_JOB) throw new UnrecoverableError(`Unknown job name "${job.name}"`);

  try {
    const parsed = parseRankJob(job.data, deps.run.intervalHours);
    const expected = rankRunIds(
      parsed.keywordId.toHexString(),
      parsed.slotStart,
      deps.run.intervalHours,
    ).jobId;
    if (job.id !== expected) {
      throw new UnrecoverableError('INVALID_JOB: job id does not match its keyword and slot');
    }

    const outcome = await processRankRun(job.data, deps.run);
    const detail =
      outcome.status === 'completed'
        ? `position ${outcome.position ?? 'not found'}${outcome.fromCache ? ' (cached)' : ''}`
        : outcome.reason;
    deps.log(`Rank job ${job.id}: ${outcome.status} (${detail})`);
    return outcome;
  } catch (err) {
    if (err instanceof UnrecoverableError || !isRetryable(err)) {
      throw err instanceof UnrecoverableError ? err : unrecoverable(err);
    }
    throw err;
  }
}

export interface CreateRankWorkerOptions {
  connection: Redis;
  handler: RankJobHandlerDeps;
  logError: (message: string, err: unknown) => void;
  /** Overrides for tests (e.g. short lock durations); production uses the defaults above. */
  workerOptions?: Partial<WorkerOptions>;
}

export function createRankWorker({
  connection,
  handler,
  logError,
  workerOptions = {},
}: CreateRankWorkerOptions): Worker {
  const worker = new Worker(RANK_QUEUE_NAME, (job) => handleRankJob(job, handler), {
    ...RANK_WORKER_DEFAULTS,
    ...workerOptions,
    connection,
  });
  worker.on('failed', (job, err) => {
    const attempt = job
      ? `attempt ${job.attemptsMade}/${job.opts.attempts ?? RANK_JOB_ATTEMPTS}`
      : '';
    logError(`Rank job ${job?.id ?? '(unknown)'} failed ${attempt}`.trim(), err);
  });
  // Without a listener, Node would treat worker errors (e.g. a lost Redis connection) as
  // unhandled. They are logged through the redacting logger instead.
  worker.on('error', (err) => logError('Rank worker error', err));
  return worker;
}
