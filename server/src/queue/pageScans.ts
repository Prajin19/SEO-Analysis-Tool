import { createHash } from 'node:crypto';
import { Queue, UnrecoverableError, Worker, type Job, type WorkerOptions } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Db } from 'mongodb';
import { createKeywordRepository } from '../models/keywordRepository.js';
import {
  createScanRepository,
  parseObjectId,
  type Owner,
  type ScanDocument,
} from '../models/scanRepository.js';
import { createDrainer } from './drain.js';
import { closeRedis, connectRedis, createRedis } from './redis.js';

/**
 * Daily scans of the pages linked to keywords: a BullMQ queue `page-scan` and its worker. Comparing
 * one day's scan with the next is how the app learns what changed on a page, and when.
 *
 * - **One scan per user, page and UTC day.** All three are in the job id, so two keywords with the
 *   same page, a repeated tick or a second server copy add nothing. Finished jobs are kept for two
 *   days for that reason: a page that fails isn't tried again until tomorrow.
 * - **Not needed twice:** a page the user already scanned today is skipped.
 * - **Missed days are never made up**, like rank checks: a scan only shows the page as it is now.
 * - **Only our own errors are retried** (e.g. the database is down). A page that can't be scanned is
 *   a result: it is stored as a failed scan.
 */

export const PAGE_SCAN_QUEUE_NAME = 'page-scan';
export const PAGE_SCAN_JOB = 'page-scan';
const TICK_JOB = 'tick';
const TICK_SCHEDULER_ID = 'page-scan-tick';
/** Ten minutes into each UTC day. */
const TICK_PATTERN = '10 0 * * *';

const ATTEMPTS = 3;
const BACKOFF_MS = 30_000;
const DONE_JOB_RETENTION_SECONDS = 2 * 24 * 60 * 60;
const FAILED_JOB_RETENTION_SECONDS = 7 * 24 * 60 * 60;

const WORKER_DEFAULTS = { concurrency: 2, drainDelay: 30 } satisfies Partial<WorkerOptions>;

export interface PageScanJobData {
  userId: string;
  url: string;
  /** The UTC day the scan is for, `yyyy-mm-dd`. */
  day: string;
}

const utcDay = (time: Date) => time.toISOString().slice(0, 10);

/** The address is hashed: it can be long, and BullMQ job ids must not contain `:`. */
export function pageScanJobId(userId: string, url: string, day: string): string {
  const page = createHash('sha256').update(url).digest('hex').slice(0, 24);
  return `page-${userId}-${page}-${day}`;
}

export interface PageScanJobDeps {
  isPageLinked: (owner: Owner, url: string) => Promise<boolean>;
  hasCompletedScanSince: (owner: Owner, url: string, since: Date) => Promise<boolean>;
  /** Scans and stores the result; a page that can't be scanned is a stored result too. */
  createScan: (owner: Owner, url: string) => Promise<Pick<ScanDocument, 'scanStatus'>>;
  now: () => Date;
  log: (message: string) => void;
}

type PageScanWorkerJob = Pick<Job, 'id' | 'name' | 'data'>;

function parseJob(job: PageScanWorkerJob): { owner: Owner; url: string; day: string } {
  if (job.name !== PAGE_SCAN_JOB) throw new UnrecoverableError(`Unknown job name "${job.name}"`);
  const { userId, url, day } = (job.data ?? {}) as Partial<PageScanJobData>;
  const ownerId = typeof userId === 'string' ? parseObjectId(userId) : null;
  if (
    !ownerId ||
    typeof url !== 'string' ||
    typeof day !== 'string' ||
    job.id !== pageScanJobId(ownerId.toHexString(), url, day)
  ) {
    throw new UnrecoverableError('INVALID_JOB: page scan job data or id is invalid');
  }
  return { owner: { userId: ownerId }, url, day };
}

/** What the worker runs for each page. Exported so its decisions can be tested without Redis. */
export async function handlePageScanJob(
  job: PageScanWorkerJob,
  { isPageLinked, hasCompletedScanSince, createScan, now, log }: PageScanJobDeps,
): Promise<'completed' | 'failed' | 'skipped'> {
  const { owner, url, day } = parseJob(job);
  const skip = (reason: string) => {
    log(`Page scan job ${job.id}: skipped (${reason})`);
    return 'skipped' as const;
  };

  if (utcDay(now()) !== day) return skip('its day is over');
  if (!(await isPageLinked(owner, url))) return skip('page no longer linked');
  if (await hasCompletedScanSince(owner, url, new Date(`${day}T00:00:00.000Z`))) {
    return skip('already scanned today');
  }
  const { scanStatus } = await createScan(owner, url);
  const outcome = scanStatus === 'completed' ? 'completed' : 'failed';
  log(`Page scan job ${job.id}: ${outcome}`);
  return outcome;
}

export interface PageScanOptions {
  redisUrl: string;
  now?: () => Date;
  /** Overrides for tests. */
  backoffMs?: number;
  workerOptions?: Partial<WorkerOptions>;
  /** Prefix for BullMQ's Redis keys. Tests use a unique one. */
  keyPrefix?: string;
}

export interface ConnectedPageScans {
  readonly queue: Queue;
  /** Queues today's scan of a page. Adding it twice is harmless. */
  enqueue(owner: Owner, url: string): Promise<void>;
  /** Queues today's scan of every linked page. Returns how many pages are linked. */
  tick(): Promise<number>;
  /** Instead of start(), on Vercel: runs the worker until the queue is empty, then closes it. */
  drain(): Promise<void>;
  /** Starts the worker and the daily timer, and ticks once. */
  start(): Promise<void>;
  /** Stops taking new jobs and waits for active ones until `deadline` (epoch ms). */
  stopWorker(deadline: number): Promise<void>;
  /** Closes the worker (if still open), the queue and Redis. Never throws. */
  close(): Promise<void>;
}

interface Deps {
  db: Db;
  options: PageScanOptions;
  createScan: PageScanJobDeps['createScan'];
  log: (message: string) => void;
  logError: (message: string, err: unknown) => void;
}

/** Same two-phase lifecycle as rank tracking (queue/ranking.ts): connect, then start. */
export async function connectPageScans({
  db,
  options,
  createScan,
  log,
  logError,
}: Deps): Promise<ConnectedPageScans> {
  const {
    redisUrl,
    now = () => new Date(),
    backoffMs = BACKOFF_MS,
    workerOptions,
    keyPrefix,
  } = options;
  const prefix = keyPrefix ? { prefix: keyPrefix } : {};

  const queueRedis: Redis = createRedis(redisUrl, { logError });
  const workerRedis: Redis = createRedis(redisUrl, { logError });
  let queue: Queue;
  try {
    await connectRedis(queueRedis);
    await connectRedis(workerRedis);
    queue = new Queue(PAGE_SCAN_QUEUE_NAME, { connection: queueRedis, ...prefix });
    await queue.waitUntilReady();
  } catch (err) {
    await closeRedis(workerRedis);
    await closeRedis(queueRedis);
    throw err;
  }
  const openQueue = queue;

  const keywords = createKeywordRepository(db, { now });
  const scans = createScanRepository(db, { now });
  const jobDeps: PageScanJobDeps = {
    isPageLinked: keywords.isPageLinked,
    hasCompletedScanSince: scans.hasCompletedSince,
    createScan,
    now,
    log,
  };

  async function enqueue(owner: Owner, url: string): Promise<void> {
    const data: PageScanJobData = { userId: owner.userId.toHexString(), url, day: utcDay(now()) };
    await openQueue.add(PAGE_SCAN_JOB, data, {
      jobId: pageScanJobId(data.userId, url, data.day),
      attempts: ATTEMPTS,
      backoff: { type: 'exponential', delay: backoffMs },
      removeOnComplete: { age: DONE_JOB_RETENTION_SECONDS },
      removeOnFail: { age: FAILED_JOB_RETENTION_SECONDS },
    });
  }

  async function tick(): Promise<number> {
    const pages = await keywords.listLinkedPages();
    for (const { owner, url } of pages) await enqueue(owner, url);
    return pages.length;
  }

  function openWorker(): Worker {
    const opened = new Worker(
      PAGE_SCAN_QUEUE_NAME,
      (job) => (job.name === TICK_JOB ? tick() : handlePageScanJob(job, jobDeps)),
      { ...WORKER_DEFAULTS, ...workerOptions, connection: workerRedis, ...prefix },
    );
    opened.on('failed', (job, err) =>
      logError(`Page scan job ${job?.id ?? '(unknown)'} failed`, err),
    );
    opened.on('error', (err) => logError('Page scan worker error', err));
    return opened;
  }

  let worker: Worker | undefined;
  let stopping: Promise<void> | undefined;
  let closing: Promise<void> | undefined;

  async function stopWorker(deadline: number): Promise<void> {
    if (!worker) return;
    const running = worker;
    let timer: NodeJS.Timeout | undefined;
    const finished = await Promise.race([
      running.pause(false).then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now()));
      }),
    ]).catch(() => false);
    clearTimeout(timer);
    // A job cut off here goes back in the queue through BullMQ's stalled-job check.
    await running
      .close(!finished)
      .catch((err: unknown) => logError('Closing the page scan worker failed', err));
  }

  return {
    queue: openQueue,
    enqueue,
    tick,
    drain: createDrainer({ queue: openQueue, openWorker, log }),
    async start() {
      worker = openWorker();
      await worker.waitUntilReady();
      await openQueue.upsertJobScheduler(
        TICK_SCHEDULER_ID,
        { pattern: TICK_PATTERN, tz: 'UTC' },
        {
          name: TICK_JOB,
          data: {},
          opts: { attempts: 1, removeOnComplete: true, removeOnFail: { count: 50 } },
        },
      );
      log(`Daily page scans started (${await tick()} linked page(s))`);
    },
    stopWorker: (deadline) => (stopping ??= stopWorker(deadline)),
    close: () =>
      (closing ??= (async () => {
        await (stopping ??= stopWorker(Date.now() + 1_000));
        await openQueue
          .close()
          .catch((err: unknown) => logError('Closing the page scan queue failed', err));
        await closeRedis(workerRedis);
        await closeRedis(queueRedis);
      })()),
  };
}
