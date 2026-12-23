import type { Redis } from 'ioredis';
import { CREDIT_KEY_TTL_MS, RESERVE_CREDIT } from '../rank/serpStore.js';

/**
 * The app's own daily cap on Gemini calls (`GEMINI_DAILY_CAP`), like Serper's: a Redis counter
 * per UTC day, checked and increased in one Lua script (the same one serpStore uses), so two
 * workers can never both take the last call. A call that fails still counts, which makes the
 * cap a firm upper bound on requests. Over the cap, reports fall back to the rules report.
 */

/** e.g. `gemini-calls:2026-12-11` (UTC day). */
export function aiQuotaKey(now: Date, prefix = ''): string {
  return `${prefix}gemini-calls:${now.toISOString().slice(0, 10)}`;
}

export interface AiQuotaOptions {
  dailyCap: number;
  /** Prepended to the key (tests use a unique prefix). */
  keyPrefix?: string;
  now?: () => Date;
}

/** Returns a function that reserves one call; false (and nothing counted) when the cap is reached. */
export function createAiQuota(
  redis: Redis,
  { dailyCap, keyPrefix = '', now = () => new Date() }: AiQuotaOptions,
): () => Promise<boolean> {
  return async () => {
    const used = await redis.eval(
      RESERVE_CREDIT,
      1,
      aiQuotaKey(now(), keyPrefix),
      dailyCap,
      CREDIT_KEY_TTL_MS,
    );
    return Number(used) > 0;
  };
}
