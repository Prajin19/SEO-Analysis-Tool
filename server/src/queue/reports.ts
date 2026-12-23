import {
  Queue,
  UnrecoverableError,
  Worker,
  type Job,
  type JobsOptions,
  type WorkerOptions,
} from 'bullmq';
import type { Redis } from 'ioredis';
import type { Db, ObjectId } from 'mongodb';
import { findAppError } from '../lib/errors.js';
import { describeError } from '../lib/redact.js';
import {
  createScanRepository,
  parseObjectId,
  type ScanRepository,
} from '../models/scanRepository.js';
import { createAiQuota } from '../report/aiQuota.js';
import { createGeminiClient, type GeminiClient } from '../report/geminiClient.js';
import {
  processReportJob,
  type ProcessReportDeps,
  type ReportJobOutcome,
} from '../report/generateReport.js';
import { createDrainer } from './drain.js';
import { closeRedis, connectRedis, createRedis } from './redis.js';

/**
 * Background report generation (Milestone 6): a BullMQ queue `report` and its worker.
 *
 * - **Why a queue, not inline in POST /api/scans:** a Gemini call can take seconds and can
 *   fail. Running it in the background keeps the scan response fast, lets temporary errors be
 *   retried with backoff, and keeps "scan finished" and "report finished" independent (the
 *   metrics are shown at once; the report appears when ready).
 * - **One job per scan**, id `report-{scanId}` (colon-free, as BullMQ requires): adding it
 *   twice does nothing while the job exists. Completed jobs are removed at once, because the
 *   scan's own `reportStatus` (not the job) is what prevents a second report.
 * - **Retries:** 3 attempts, 10 s then 20 s apart, only for temporary Gemini errors. The
 *   final attempt never throws for Gemini problems: it stores the rules report instead. If
 *   the job still fails (e.g. the database is down), the report is marked `failed`.
 * - **Restarts:** at startup, every scan whose report is still `pending` or `generating` is
 *   queued again (a crash, or Redis being briefly unreachable when the scan finished).
 * - **Rate:** 1 job at a time and at most 1 every 4 s, which keeps Gemini usage slow and
 *   steady (well under free-tier per-minute limits), on top of the daily cap.
 */

export const REPORT_QUEUE_NAME = 'report';
export const REPORT_JOB = 'report';
export const REPORT_JOB_ATTEMPTS = 3;
export const REPORT_BACKOFF_MS = 10_000;
/** Most open reports re-queued at one startup. */
export const RESUME_LIMIT = 500;
const FAILED_JOB_RETENTION_SECONDS = 7 * 24 * 60 * 60;

export const REPORT_WORKER_DEFAULTS = {
  concurrency: 1,
  limiter: { max: 1, duration: 4_000 },
  drainDelay: 30,
} satisfies Partial<WorkerOptions>;

export interface ReportJobData {
  scanId: string;
}

export function reportJobId(scanId: string): string {
  return `report-${scanId}`;
}

export function reportJobOptions(backoffMs = REPORT_BACKOFF_MS): JobsOptions {
  return {
    attempts: REPORT_JOB_ATTEMPTS,
    backoff: { type: 'exponential', delay: backoffMs },
    removeOnComplete: true,
    removeOnFail: { age: FAILED_JOB_RETENTION_SECONDS },
  };
}

type ReportWorkerJob = Pick<Job, 'id' | 'name' | 'data' | 'attemptsMade' | 'opts'>;

export interface ReportJobHandlerDeps {
  report: ProcessReportDeps;
  log: (message: string) => void;
}

function parseJob(job: ReportWorkerJob): ObjectId {
  if (job.name !== REPORT_JOB) throw new UnrecoverableError(`Unknown job name "${job.name}"`);
  const data = job.data as Partial<ReportJobData> | null;
  const scanId = typeof data?.scanId === 'string' ? parseObjectId(data.scanId) : null;
  if (!scanId || job.id !== reportJobId(scanId.toHexString())) {
    throw new UnrecoverableError('INVALID_JOB: report job data or id is invalid');
  }
  return scanId;
}

/**
 * What the worker runs for each job. Exported so its decisions can be tested without Redis.
 *
 * `attemptsMade` counts the attempts that already failed, so this is the final attempt when
 * `attemptsMade + 1` reaches the job's `attempts`.
 */
export async function handleReportJob(
  job: ReportWorkerJob,
  deps: ReportJobHandlerDeps,
): Promise<ReportJobOutcome> {
  const scanId = parseJob(job);
  const isFinalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? REPORT_JOB_ATTEMPTS);
  try {
    const outcome = await processReportJob(scanId, { isFinalAttempt }, deps.report);
    const detail =
      outcome.status === 'completed'
        ? `${outcome.source}${outcome.fallbackReason ? `, ${outcome.fallbackReason}` : ''}`
        : outcome.reason;
    deps.log(`Report job ${job.id}: ${outcome.status} (${detail})`);
    return outcome;
  } catch (err) {
    if (!isFinalAttempt) throw err; // BullMQ retries with backoff
    // Out of attempts: record the failure so the scan doesn't stay "generating" for good.
    await deps.report.scans
      .markReportFailed(scanId)
      .catch((markErr: unknown) => deps.report.logError('Marking a report failed failed', markErr));
    const appError = findAppError(err);
    throw new UnrecoverableError(
      appError ? `${appError.code}: ${appError.message}` : describeError(err),
    );
  }
}

export interface ReportOptions {
  redisUrl: string;
  /** null disables AI: every report is the rules report (`AI_DISABLED`). */
  gemini: { apiKey: string; model: string } | null;
  dailyCap: number;
  /** Overrides for tests. */
  createGemini?: (options: { apiKey: string; model: string }) => GeminiClient;
  workerOptions?: Partial<WorkerOptions>;
  backoffMs?: number;
  now?: () => Date;
  /** Prefix for every Redis key reports write (BullMQ's and the daily counter). */
  keyPrefix?: string;
}

export interface ConnectedReports {
  readonly queue: Queue;
  /** Queues the report job for a scan. Adding it twice is harmless. */
  enqueue(scanId: ObjectId): Promise<void>;
  /** Queues every report still open (a crash, or Redis briefly unreachable). Returns how many. */
  requeueOpen(): Promise<number>;
  /** Instead of start(), on Vercel: runs the worker until the queue is empty, then closes it. */
  drain(): Promise<void>;
  /** Starts the worker and re-queues reports left open by a previous run. */
  start(): Promise<void>;
  /** Stops taking new jobs and waits for the active one until `deadline` (epoch ms). */
  stopWorker(deadline: number): Promise<void>;
  /** Closes the worker (if still open), the queue and Redis. Never throws. */
  close(): Promise<void>;
}

interface Deps {
  db: Db;
  options: ReportOptions;
  log: (message: string) => void;
  logError: (message: string, err: unknown) => void;
}

/** Same two-phase lifecycle as rank tracking (queue/ranking.ts): connect, then start. */
export async function connectReports({
  db,
  options,
  log,
  logError,
}: Deps): Promise<ConnectedReports> {
  const {
    redisUrl,
    gemini: geminiConfig,
    dailyCap,
    createGemini = createGeminiClient,
    workerOptions = {},
    backoffMs,
    now = () => new Date(),
    keyPrefix,
  } = options;

  const queueRedis: Redis = createRedis(redisUrl, { logError });
  const workerRedis: Redis = createRedis(redisUrl, { logError });
  let queue: Queue;
  try {
    await connectRedis(queueRedis);
    await connectRedis(workerRedis);
    queue = new Queue(REPORT_QUEUE_NAME, {
      connection: queueRedis,
      ...(keyPrefix ? { prefix: keyPrefix } : {}),
    });
    await queue.waitUntilReady();
  } catch (err) {
    await closeRedis(workerRedis);
    await closeRedis(queueRedis);
    throw err;
  }

  const scans: ScanRepository = createScanRepository(db, { now });
  const reportDeps: ProcessReportDeps = {
    scans,
    gemini: geminiConfig ? createGemini(geminiConfig) : null,
    reserveAiCall: createAiQuota(queueRedis, {
      dailyCap,
      now,
      ...(keyPrefix ? { keyPrefix: `${keyPrefix}:` } : {}),
    }),
    logError,
    now,
  };
  const opts = reportJobOptions(backoffMs);
  const openQueue = queue;

  async function enqueue(scanId: ObjectId): Promise<void> {
    const hex = scanId.toHexString();
    const data: ReportJobData = { scanId: hex };
    await openQueue.add(REPORT_JOB, data, { ...opts, jobId: reportJobId(hex) });
  }

  async function requeueOpen(): Promise<number> {
    const open = await scans.findOpenReports(RESUME_LIMIT);
    for (const scanId of open) await enqueue(scanId);
    return open.length;
  }

  function openWorker(): Worker {
    const opened = new Worker(
      REPORT_QUEUE_NAME,
      (job) => handleReportJob(job, { report: reportDeps, log }),
      {
        ...REPORT_WORKER_DEFAULTS,
        ...workerOptions,
        connection: workerRedis,
        ...(keyPrefix ? { prefix: keyPrefix } : {}),
      },
    );
    opened.on('failed', (job, err) => logError(`Report job ${job?.id ?? '(unknown)'} failed`, err));
    opened.on('error', (err) => logError('Report worker error', err));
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
    // A job cut off here stays `generating`; the next startup re-queues it.
    await running
      .close(!finished)
      .catch((err: unknown) => logError('Closing the report worker failed', err));
  }

  return {
    queue: openQueue,
    enqueue,
    requeueOpen,
    drain: createDrainer({ queue: openQueue, openWorker, log }),
    async start() {
      worker = openWorker();
      await worker.waitUntilReady();

      const open = await requeueOpen();
      const mode = geminiConfig
        ? `AI model ${geminiConfig.model}, at most ${dailyCap} calls a day`
        : 'AI disabled (no GEMINI_API_KEY): rules-based reports only';
      log(`Reports started (${mode}; ${open} open report(s) queued)`);
    },
    stopWorker: (deadline) => (stopping ??= stopWorker(deadline)),
    close: () =>
      (closing ??= (async () => {
        await (stopping ??= stopWorker(Date.now() + 1_000));
        await openQueue
          .close()
          .catch((err: unknown) => logError('Closing the report queue failed', err));
        await closeRedis(workerRedis);
        await closeRedis(queueRedis);
      })()),
  };
}
