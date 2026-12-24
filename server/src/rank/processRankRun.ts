import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { AppError } from '../lib/errors.js';
import { logErrorRedacted } from '../lib/redact.js';
import type { KeywordRepository, Lease } from '../models/keywordRepository.js';
import type { RankRunCommitter } from '../models/rankRunCommit.js';
import { findPosition, pagesAbove } from './position.js';
import { SerperError, type SerperClient, type SerpResult } from './serperClient.js';
import { SerpStoreError, type SerpStore } from './serpStore.js';
import { isSlotOver, parseSlot, rankRunIds } from './slots.js';

/**
 * One rank check: the work a BullMQ rank job does, without any BullMQ code, so it can be
 * tested on its own (Step 6 wraps it in a worker).
 *
 * 1. **Validate** the job data. The runId was generated once, at enqueue time; it must
 *    match the keyword and slot exactly. Invalid data fails without retrying.
 * 2. **Acquire the lease** (one atomic update). Not due, or held by someone else → skipped.
 * 3. **SERP data:** the cached response for this run if there is one. Otherwise, if the
 *    slot is already over (a late retry), skip with **no Serper call** (the stale-slot
 *    guard). Otherwise renew the lease, then fetch through the single-flight lock and the
 *    daily credit cap, which caches the response.
 * 4. **Position:** the first organic result on the target domain, or null, and the pages above it.
 * 5. **Commit:** renew the lease, then store the snapshot and complete the run in one
 *    transaction that only the current, live lease holder can commit (rankRunCommit.ts).
 *    A superseded attempt therefore stores nothing, however fast it is.
 *
 * Errors: anything that goes wrong after acquiring releases the lease (fenced, so never
 * someone else's) and is rethrown. `isRetryable()` tells the worker whether BullMQ should
 * try again. Expected non-errors (cap reached, lease lost, slot over) return `skipped`.
 */

/**
 * Time budget for one run, well below the 15-minute lease. It is **checked before** the
 * Serper call and before the commit begins; it does not cut off work already in progress,
 * so a commit transaction that started in time may finish later (the driver can retry it
 * for up to its own limit). What stops a late commit from succeeding is the lease check
 * inside every transaction attempt (rankRunCommit.ts), not this budget.
 */
export const RANK_RUN_TIMEOUT_MS = 2 * 60 * 1000;

/** What a rank job carries (set once, when it is enqueued). */
export interface RankJobData {
  keywordId: string;
  /** `rank:{keywordId}:{slot}`. */
  runId: string;
  /** The slot label, `yyyy-mm-ddTHH` (UTC). */
  slotStart: string;
}

const RankJobDataSchema = z.object({
  keywordId: z.string().regex(/^[0-9a-f]{24}$/),
  runId: z.string(),
  slotStart: z.string(),
});

export type SkipReason =
  | 'not_acquired'
  | 'slot_not_started'
  | 'slot_over_no_cache'
  | 'daily_cap'
  | 'lease_lost'
  | 'already_stored';

export type RankRunOutcome =
  | { status: 'completed'; position: number | null; url: string | null; fromCache: boolean }
  | { status: 'skipped'; reason: SkipReason };

export type RankRunErrorCode = 'INVALID_JOB' | 'RUN_TIMEOUT';

export class RankRunError extends AppError {
  constructor(
    public override readonly code: RankRunErrorCode,
    message: string,
    readonly retryable: boolean,
  ) {
    super(code, message);
    this.name = 'RankRunError';
  }
}

/**
 * Whether a failed run should be retried. Classified errors carry their own decision;
 * anything else (e.g. a temporary MongoDB problem) is retried, which is bounded by the
 * job's attempt limit.
 */
export function isRetryable(err: unknown): boolean {
  if (err instanceof SerperError || err instanceof SerpStoreError || err instanceof RankRunError) {
    return err.retryable;
  }
  return true;
}

export interface RankRunDeps {
  keywords: KeywordRepository;
  commit: RankRunCommitter;
  serp: SerpStore;
  serper: SerperClient;
  intervalHours: number;
  now?: () => Date;
  timeoutMs?: number;
  logError?: (message: string, err: unknown) => void;
}

interface ParsedJob {
  keywordId: ObjectId;
  runId: string;
  slotStart: Date;
}

const invalidJob = (why: string) =>
  new RankRunError('INVALID_JOB', `Invalid rank job: ${why}`, false);

/** Checks the job data and that its runId is exactly the one for its keyword and slot. */
export function parseRankJob(data: unknown, intervalHours: number): ParsedJob {
  const parsed = RankJobDataSchema.safeParse(data);
  if (!parsed.success) throw invalidJob('wrong shape');
  const slotStart = parseSlot(parsed.data.slotStart);
  if (!slotStart) throw invalidJob('slotStart is not a valid slot label');

  let expected: string;
  try {
    expected = rankRunIds(parsed.data.keywordId, slotStart, intervalHours).runId;
  } catch {
    throw invalidJob('slotStart is not the start of a slot for this interval');
  }
  if (parsed.data.runId !== expected) throw invalidJob('runId does not match the keyword and slot');
  return { keywordId: new ObjectId(parsed.data.keywordId), runId: expected, slotStart };
}

const skipped = (reason: SkipReason): RankRunOutcome => ({ status: 'skipped', reason });

export async function processRankRun(data: unknown, deps: RankRunDeps): Promise<RankRunOutcome> {
  const {
    keywords,
    commit,
    serp,
    serper,
    intervalHours,
    now = () => new Date(),
    timeoutMs = RANK_RUN_TIMEOUT_MS,
    logError = logErrorRedacted,
  } = deps;
  const job = parseRankJob(data, intervalHours);

  const startedAt = now();
  if (startedAt.getTime() < job.slotStart.getTime()) return skipped('slot_not_started');

  const acquired = await keywords.acquireLease(job.keywordId, job.runId, startedAt);
  if (!acquired) return skipped('not_acquired');
  const lease: Lease = {
    keywordId: acquired.keywordId,
    runId: acquired.runId,
    token: acquired.token,
  };
  const { keyword } = acquired;

  const checkDeadline = () => {
    if (now().getTime() - startedAt.getTime() > timeoutMs) {
      throw new RankRunError('RUN_TIMEOUT', `Rank run took longer than ${timeoutMs} ms`, true);
    }
  };
  // Fenced: releases only our own lease. A failure is logged; the lease then goes stale.
  const release = async () => {
    try {
      await keywords.releaseLease(lease);
    } catch (err) {
      logError('Could not release a rank lease', err);
    }
  };

  try {
    let result: SerpResult;
    let fromCache = true;
    const cached = await serp.getCached(job.runId);
    if (cached) {
      result = cached;
    } else if (isSlotOver(job.slotStart, intervalHours, now())) {
      // A retry after its slot ended may only finish from the cache (CLAUDE.md).
      await release();
      return skipped('slot_over_no_cache');
    } else {
      checkDeadline();
      if (!(await keywords.renewLease(lease, now()))) return skipped('lease_lost');
      result = await serp.getOrFetch(job.runId, () => {
        fromCache = false;
        return serper.search({ query: keyword.term, country: keyword.country });
      });
    }

    const match = findPosition(result.organic, keyword.targetDomain);

    checkDeadline();
    if (!(await keywords.renewLease(lease, now()))) return skipped('lease_lost');
    const outcome = await commit.commitRun(lease, {
      userId: keyword.userId,
      slotStart: job.slotStart,
      intervalHours,
      checkedAt: now(),
      position: match?.position ?? null,
      url: match?.url ?? null,
      pagesAbove: pagesAbove(result.organic, match),
    });
    if (outcome === 'lease_lost') return skipped('lease_lost');
    if (outcome === 'already_stored') {
      await release();
      return skipped('already_stored');
    }
    return {
      status: 'completed',
      position: match?.position ?? null,
      url: match?.url ?? null,
      fromCache,
    };
  } catch (err) {
    await release();
    if (err instanceof SerpStoreError && err.code === 'SERPER_DAILY_CAP_REACHED') {
      return skipped('daily_cap');
    }
    throw err;
  }
}
