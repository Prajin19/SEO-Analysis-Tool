import { Queue, type JobsOptions } from 'bullmq';
import type { Redis } from 'ioredis';
import type { ObjectId } from 'mongodb';
import type { KeywordRepository } from '../models/keywordRepository.js';
import type { RankJobData } from '../rank/processRankRun.js';
import { formatSlot, isAllowedInterval, rankRunIds, slotStart } from '../rank/slots.js';

/**
 * The BullMQ queue for rank checks, and the "tick" that fills it.
 *
 * - **Two kinds of job** share the queue `rank-check`:
 *   - `rank`: check one keyword for one slot. Data `{ keywordId, runId, slotStart }`; the
 *     runId is computed **once, here, at enqueue time**, and every retry reuses it.
 *   - `tick`: find due keywords and enqueue a `rank` job for each. A BullMQ job scheduler
 *     adds one at every slot boundary + 5 minutes; the server also ticks once at startup.
 * - **Deterministic job ids** (`rank-{keywordId}-{slot}`, colon-free as BullMQ requires):
 *   adding a job whose id already exists does nothing, so two ticks in the same slot give
 *   one job. Completed jobs are kept for 2 × the interval, which is what makes that true for
 *   the whole slot; failed jobs are kept for 7 days for inspection.
 * - **Retries** (plan decision D4): 3 attempts in total, exponential backoff from 30 s, so
 *   the waits are 30 s and then 60 s.
 * - **Missed slots are skipped, never backfilled:** a tick always enqueues the *current*
 *   slot, even for a keyword that has been due for longer.
 */

export const RANK_QUEUE_NAME = 'rank-check';
export const RANK_JOB = 'rank';
export const TICK_JOB = 'tick';
export const TICK_SCHEDULER_ID = 'rank-tick';
/** Minutes after each slot boundary that the scheduler ticks. */
export const TICK_OFFSET_MINUTES = 5;

export const RANK_JOB_ATTEMPTS = 3;
export const RANK_BACKOFF_MS = 30_000;
const FAILED_JOB_RETENTION_SECONDS = 7 * 24 * 60 * 60;

/** How long BullMQ keeps a completed job: 2 × the interval, so its id blocks duplicates. */
export function completedRetentionSeconds(intervalHours: number): number {
  if (!isAllowedInterval(intervalHours)) {
    throw new RangeError(`Unsupported rank check interval: ${intervalHours}`);
  }
  return 2 * intervalHours * 60 * 60;
}

/** Default options for rank jobs. `backoffMs` is configurable only so tests run fast. */
export function rankJobOptions(intervalHours: number, backoffMs = RANK_BACKOFF_MS): JobsOptions {
  return {
    attempts: RANK_JOB_ATTEMPTS,
    // BullMQ's exponential backoff waits delay × 2^(attempt − 1): 30 s, then 60 s.
    backoff: { type: 'exponential', delay: backoffMs },
    removeOnComplete: { age: completedRetentionSeconds(intervalHours) },
    removeOnFail: { age: FAILED_JOB_RETENTION_SECONDS },
  };
}

/** The scheduler's cron pattern, in UTC: e.g. `5 *\/6 * * *` = 00:05, 06:05, 12:05, 18:05. */
export function tickPattern(intervalHours: number): string {
  if (!isAllowedInterval(intervalHours)) {
    throw new RangeError(`Unsupported rank check interval: ${intervalHours}`);
  }
  return `${TICK_OFFSET_MINUTES} */${intervalHours} * * *`;
}

/** @param prefix BullMQ's key prefix (default "bull"); tests use a unique one. */
export function createRankQueue(connection: Redis, prefix?: string): Queue {
  // The queue only adds and reads jobs, so it shares the app's normal Redis connection.
  return new Queue(RANK_QUEUE_NAME, { connection, ...(prefix ? { prefix } : {}) });
}

/** Creates (or updates, if the interval changed) the persistent tick scheduler. */
export async function upsertTickScheduler(queue: Queue, intervalHours: number): Promise<void> {
  await queue.upsertJobScheduler(
    TICK_SCHEDULER_ID,
    { pattern: tickPattern(intervalHours), tz: 'UTC' },
    {
      name: TICK_JOB,
      data: {},
      opts: { attempts: 1, removeOnComplete: true, removeOnFail: { count: 50 } },
    },
  );
}

export interface EnqueueDueOptions {
  queue: Queue;
  keywords: KeywordRepository;
  intervalHours: number;
  now: Date;
  /** Exposed for tests; production uses the default 30 s. */
  backoffMs?: number;
}

/**
 * One tick: clears stale leases, then adds a `rank` job for the current slot for every due
 * keyword. Safe to run any number of times per slot. Returns how many keywords were due.
 */
export async function enqueueDue({
  queue,
  keywords,
  intervalHours,
  now,
  backoffMs,
}: EnqueueDueOptions): Promise<number> {
  await keywords.clearStaleLeases(now);
  const due = await keywords.findDue(now);
  if (due.length === 0) return 0;

  const start = slotStart(now, intervalHours);
  const slot = formatSlot(start);
  const opts = rankJobOptions(intervalHours, backoffMs);
  await queue.addBulk(
    due.map((keyword) => {
      const keywordId = keyword._id.toHexString();
      const { runId, jobId } = rankRunIds(keywordId, start, intervalHours);
      const data: RankJobData = { keywordId, runId, slotStart: slot };
      return { name: RANK_JOB, data, opts: { ...opts, jobId } };
    }),
  );
  return due.length;
}

export interface EnqueueKeywordOptions {
  queue: Queue;
  keywordId: ObjectId;
  intervalHours: number;
  now: Date;
  backoffMs?: number;
}

/**
 * Adds the `rank` job for one keyword's current slot: used when a keyword is created, so its
 * first check doesn't wait for the next tick. Same job id and runId as a tick would use, so
 * a tick in the same slot adds nothing more.
 */
export async function enqueueKeyword({
  queue,
  keywordId,
  intervalHours,
  now,
  backoffMs,
}: EnqueueKeywordOptions): Promise<void> {
  const start = slotStart(now, intervalHours);
  const hex = keywordId.toHexString();
  const { runId, jobId } = rankRunIds(hex, start, intervalHours);
  const data: RankJobData = { keywordId: hex, runId, slotStart: formatSlot(start) };
  await queue.add(RANK_JOB, data, { ...rankJobOptions(intervalHours, backoffMs), jobId });
}
