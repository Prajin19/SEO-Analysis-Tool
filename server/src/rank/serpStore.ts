import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { AppError } from '../lib/errors.js';
import { isAllowedInterval } from './slots.js';
import type { SerpResult } from './serperClient.js';

/**
 * Redis-backed protection around Serper calls, so each run costs at most one credit:
 *
 * 1. **Cache** `serp:{runId}`, with a TTL of 2 × the check interval. A retry of a run reuses
 *    the stored response instead of paying again. The TTL is the intended recovery window
 *    for a run, not a guarantee (CLAUDE.md): a retry that comes later finds no cache.
 * 2. **Single-flight lock** `serp-lock:{runId}`: `SET … NX PX 30000` with a random token.
 *    Only the holder calls Serper. Everyone else polls the cache for up to ~15 s, then gives
 *    up with a retryable error. The lock is released with a compare-and-delete (Lua), so a
 *    holder whose lock expired can never delete someone else's lock.
 * 3. **Daily credit cap** `serper-credits:{yyyy-mm-dd}` (UTC), checked and counted in one
 *    Lua script before every Serper call. Over the cap, nothing is called.
 *
 * The first response stored for a run wins: the cache is written with `NX`, and a holder
 * that finds a response already there returns that one. Every caller of a run therefore
 * sees the same results.
 */

export const LOCK_TTL_MS = 30_000;
export const LOCK_WAIT_MS = 15_000;
export const LOCK_POLL_MS = 250;
/** The credit counter outlives its day, so a run near midnight still finds it. */
export const CREDIT_KEY_TTL_MS = 48 * 60 * 60 * 1000;

export type SerpStoreErrorCode = 'SERPER_DAILY_CAP_REACHED' | 'SERP_LOCK_TIMEOUT';

export class SerpStoreError extends AppError {
  readonly retryable: boolean;

  constructor(
    public override readonly code: SerpStoreErrorCode,
    message: string,
  ) {
    super(code, message);
    this.name = 'SerpStoreError';
    // Over the cap: retrying today can't succeed, so the slot is skipped. A busy lock is
    // temporary: the other caller's response will usually be cached by the next attempt.
    this.retryable = code === 'SERP_LOCK_TIMEOUT';
  }
}

export interface SerpStore {
  getCached(runId: string): Promise<SerpResult | null>;
  /**
   * The run's SERP: from the cache, otherwise fetched once (lock → credit cap → `fetch` →
   * cache). @throws SerpStoreError, or whatever `fetch` throws.
   */
  getOrFetch(runId: string, fetch: () => Promise<SerpResult>): Promise<SerpResult>;
  /** Counts one Serper call against today's cap. False (and nothing counted) when full. */
  reserveCredit(): Promise<boolean>;
}

export interface SerpStoreOptions {
  intervalHours: number;
  dailyCap: number;
  /** Prepended to every key (tests use a unique prefix). */
  keyPrefix?: string;
  now?: () => Date;
  lockTtlMs?: number;
  lockWaitMs?: number;
  lockPollMs?: number;
}

/** The cached form is validated on read; anything else counts as a cache miss. */
const CachedSerpSchema = z.object({
  organic: z.array(
    z.object({
      position: z.number().int().positive(),
      link: z.string(),
      title: z.string().nullable(),
    }),
  ),
});

/** Deletes the lock only if it still holds our token. */
const RELEASE_LOCK = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`;

/** Counts a credit unless the cap is reached. Returns the new count, or -1 when full. */
export const RESERVE_CREDIT = `
local used = tonumber(redis.call('GET', KEYS[1]) or '0')
if used >= tonumber(ARGV[1]) then
  return -1
end
used = redis.call('INCR', KEYS[1])
if used == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
return used`;

export function serpCacheKey(runId: string, prefix = ''): string {
  return `${prefix}serp:${runId}`;
}

export function serpLockKey(runId: string, prefix = ''): string {
  return `${prefix}serp-lock:${runId}`;
}

/** The UTC day's credit counter, e.g. `serper-credits:2026-11-29`. */
export function creditKey(now: Date, prefix = ''): string {
  return `${prefix}serper-credits:${now.toISOString().slice(0, 10)}`;
}

/** 2 × the check interval, in seconds (12 h for the default 6 h interval). */
export function cacheTtlSeconds(intervalHours: number): number {
  if (!isAllowedInterval(intervalHours)) {
    throw new RangeError(`Unsupported rank check interval: ${intervalHours}`);
  }
  return 2 * intervalHours * 60 * 60;
}

/** Parses a cached value; null for anything missing or malformed. */
export function parseCached(value: string | null): SerpResult | null {
  if (value === null) return null;
  try {
    const parsed = CachedSerpSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function createSerpStore(redis: Redis, options: SerpStoreOptions): SerpStore {
  const {
    intervalHours,
    dailyCap,
    keyPrefix = '',
    now = () => new Date(),
    lockTtlMs = LOCK_TTL_MS,
    lockWaitMs = LOCK_WAIT_MS,
    lockPollMs = LOCK_POLL_MS,
  } = options;
  const ttlSeconds = cacheTtlSeconds(intervalHours);
  if (!Number.isInteger(dailyCap) || dailyCap < 1) {
    throw new RangeError('dailyCap must be a positive integer');
  }

  const getCached = async (runId: string) =>
    parseCached(await redis.get(serpCacheKey(runId, keyPrefix)));

  async function reserveCredit(): Promise<boolean> {
    const used = await redis.eval(
      RESERVE_CREDIT,
      1,
      creditKey(now(), keyPrefix),
      dailyCap,
      CREDIT_KEY_TTL_MS,
    );
    return Number(used) > 0;
  }

  /** Stores the response unless one is already stored; returns whichever is stored. */
  async function storeFirst(runId: string, result: SerpResult): Promise<SerpResult> {
    const key = serpCacheKey(runId, keyPrefix);
    const stored = await redis.set(key, JSON.stringify(result), 'EX', ttlSeconds, 'NX');
    if (stored === 'OK') return result;
    return (await getCached(runId)) ?? result;
  }

  async function fetchAsHolder(
    runId: string,
    fetch: () => Promise<SerpResult>,
  ): Promise<SerpResult> {
    // Another holder may have filled the cache between our miss and taking the lock.
    const cached = await getCached(runId);
    if (cached) return cached;
    if (!(await reserveCredit())) {
      throw new SerpStoreError(
        'SERPER_DAILY_CAP_REACHED',
        `The daily Serper limit (${dailyCap}) has been reached`,
      );
    }
    return storeFirst(runId, await fetch());
  }

  async function waitForCache(runId: string): Promise<SerpResult> {
    const deadline = Date.now() + lockWaitMs;
    while (Date.now() < deadline) {
      await sleep(lockPollMs);
      const cached = await getCached(runId);
      if (cached) return cached;
    }
    throw new SerpStoreError(
      'SERP_LOCK_TIMEOUT',
      'Another worker is fetching this run and did not finish in time',
    );
  }

  return {
    getCached,
    reserveCredit,

    async getOrFetch(runId, fetch) {
      const cached = await getCached(runId);
      if (cached) return cached;

      const lockKey = serpLockKey(runId, keyPrefix);
      const token = randomUUID();
      const locked = await redis.set(lockKey, token, 'PX', lockTtlMs, 'NX');
      if (locked !== 'OK') return waitForCache(runId);

      try {
        return await fetchAsHolder(runId, fetch);
      } finally {
        // A failed release must not hide the real outcome; the lock expires on its own.
        await redis.eval(RELEASE_LOCK, 1, lockKey, token).catch(() => {});
      }
    },
  };
}
