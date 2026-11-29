import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeRedis, connectRedis, createRedis } from '../../src/queue/redis.js';
import type { SerpResult } from '../../src/rank/serperClient.js';
import {
  cacheTtlSeconds,
  CREDIT_KEY_TTL_MS,
  creditKey,
  createSerpStore,
  parseCached,
  serpCacheKey,
  serpLockKey,
  type SerpStoreOptions,
} from '../../src/rank/serpStore.js';
import { assertLocalRedisUrl, TEST_REDIS_URL } from '../helpers/redis.js';

const RUN = 'rank:665f1c2e9b1d4a0012345678:2026-11-29T06';
const SERP: SerpResult = {
  organic: [{ position: 1, link: 'https://example.com/', title: 'Example' }],
};

describe('serpStore keys and values (no Redis needed)', () => {
  it('uses the key names from CLAUDE.md', () => {
    expect(serpCacheKey(RUN)).toBe(`serp:${RUN}`);
    expect(serpLockKey(RUN)).toBe(`serp-lock:${RUN}`);
    expect(creditKey(new Date('2026-11-29T23:59:59.999Z'))).toBe('serper-credits:2026-11-29');
    expect(creditKey(new Date('2026-11-30T00:00:00.000Z'))).toBe('serper-credits:2026-11-30');
    expect(serpCacheKey(RUN, 'test:')).toBe(`test:serp:${RUN}`);
  });

  it('caches for 2 × the check interval', () => {
    expect(cacheTtlSeconds(6)).toBe(12 * 60 * 60);
    expect(cacheTtlSeconds(24)).toBe(48 * 60 * 60);
    expect(() => cacheTtlSeconds(5)).toThrow(RangeError);
  });

  it('reads back exactly what was cached', () => {
    expect(parseCached(JSON.stringify(SERP))).toEqual(SERP);
  });

  it.each([null, '', 'not json', '{}', '{"organic":[{"link":"x"}]}', '[]'])(
    'treats %j in the cache as a miss',
    (value) => {
      expect(parseCached(value)).toBeNull();
    },
  );

  it('rejects an invalid interval or cap up front', () => {
    const redis = {} as Redis;
    expect(() => createSerpStore(redis, { intervalHours: 7, dailyCap: 50 })).toThrow(RangeError);
    expect(() => createSerpStore(redis, { intervalHours: 6, dailyCap: 0 })).toThrow(RangeError);
  });
});

describe.skipIf(!TEST_REDIS_URL)('serpStore against a real local Redis (TEST_REDIS_URL)', () => {
  const url = TEST_REDIS_URL as string;
  const prefix = `seo-test:${randomUUID()}:`;
  let redis: Redis;
  const NOW = new Date('2026-11-29T06:10:00.000Z');

  const store = (overrides: Partial<SerpStoreOptions> = {}) =>
    createSerpStore(redis, {
      intervalHours: 6,
      dailyCap: 50,
      keyPrefix: `${prefix}${randomUUID()}:`, // a fresh keyspace per store
      now: () => NOW,
      lockPollMs: 20,
      ...overrides,
    });

  beforeAll(async () => {
    assertLocalRedisUrl(url);
    redis = createRedis(url);
    await connectRedis(redis);
  });

  afterAll(async () => {
    if (!redis) return;
    const keys = await redis.keys(`${prefix}*`);
    if (keys.length > 0) await redis.del(...keys);
    await closeRedis(redis);
  });

  it('fetches once, caches with a 12 h TTL, and serves retries from the cache', async () => {
    const keyPrefix = `${prefix}${randomUUID()}:`;
    const serp = store({ keyPrefix });
    const fetch = vi.fn(async () => SERP);

    expect(await serp.getOrFetch(RUN, fetch)).toEqual(SERP);
    expect(await serp.getOrFetch(RUN, fetch)).toEqual(SERP);
    expect(fetch).toHaveBeenCalledTimes(1);

    const ttl = await redis.ttl(serpCacheKey(RUN, keyPrefix));
    expect(ttl).toBeGreaterThan(12 * 60 * 60 - 5);
    expect(ttl).toBeLessThanOrEqual(12 * 60 * 60);
    expect(await redis.exists(serpLockKey(RUN, keyPrefix))).toBe(0); // lock released
  });

  it('10 simultaneous callers for one run → exactly 1 Serper call, and all get its result', async () => {
    const serp = store();
    const fetch = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return SERP;
    });
    const results = await Promise.all(
      Array.from({ length: 10 }, () => serp.getOrFetch(RUN, fetch)),
    );

    expect(fetch).toHaveBeenCalledTimes(1);
    for (const result of results) expect(result).toEqual(SERP);
  });

  it('a waiter gives up with a retryable SERP_LOCK_TIMEOUT if the holder never fills the cache', async () => {
    const keyPrefix = `${prefix}${randomUUID()}:`;
    await redis.set(serpLockKey(RUN, keyPrefix), 'someone-else', 'PX', 5_000);
    const fetch = vi.fn(async () => SERP);

    const err = await store({ keyPrefix, lockWaitMs: 200 })
      .getOrFetch(RUN, fetch)
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'SERP_LOCK_TIMEOUT', retryable: true });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('releases the lock when the fetch fails, so a retry can fetch', async () => {
    const keyPrefix = `${prefix}${randomUUID()}:`;
    const serp = store({ keyPrefix });
    await expect(
      serp.getOrFetch(RUN, async () => {
        throw new Error('Serper down');
      }),
    ).rejects.toThrow('Serper down');
    expect(await redis.exists(serpLockKey(RUN, keyPrefix))).toBe(0);
    expect(await serp.getOrFetch(RUN, async () => SERP)).toEqual(SERP);
  });

  it("a holder whose lock expired never deletes the next holder's lock, and the first response wins", async () => {
    const keyPrefix = `${prefix}${randomUUID()}:`;
    // Two callers on the same keys: only the slow one's lock is short-lived. (If the second
    // holder's lock were short too, it could expire under load before the check below.)
    const serp = store({ keyPrefix, lockTtlMs: 100 });
    const nextCaller = store({ keyPrefix });
    const lockKey = serpLockKey(RUN, keyPrefix);
    const late: SerpResult = {
      organic: [{ position: 3, link: 'https://late.example/', title: null }],
    };

    let releaseSlow!: () => void;
    const slow = serp.getOrFetch(
      RUN,
      () => new Promise<SerpResult>((resolve) => (releaseSlow = () => resolve(late))),
    );
    // Wait until the slow holder really holds the lock (its fetch has started) before letting
    // the lock expire; under load, getOrFetch may take a while to get that far.
    await vi.waitFor(() => expect(releaseSlow).toBeTypeOf('function'));
    await new Promise((resolve) => setTimeout(resolve, 250)); // the slow holder's lock expires

    // A second caller takes the lock, but is still fetching when the slow one finishes.
    let releaseSecond!: () => void;
    const second = nextCaller.getOrFetch(
      RUN,
      () => new Promise<SerpResult>((resolve) => (releaseSecond = () => resolve(SERP))),
    );
    await vi.waitFor(async () => expect(await redis.exists(lockKey)).toBe(1));
    const secondToken = await redis.get(lockKey);

    releaseSlow();
    expect(await slow).toEqual(late);
    expect(await redis.get(lockKey)).toBe(secondToken); // not deleted by the slow holder

    await vi.waitFor(() => expect(releaseSecond).toBeTypeOf('function'));
    releaseSecond();
    expect(await second).toEqual(late); // the response cached first is the one everyone uses
  });

  it('enforces the daily cap atomically: of 8 simultaneous reservations with a cap of 5, exactly 5 succeed', async () => {
    const keyPrefix = `${prefix}${randomUUID()}:`;
    const serp = store({ keyPrefix, dailyCap: 5 });
    const results = await Promise.all(Array.from({ length: 8 }, () => serp.reserveCredit()));

    expect(results.filter(Boolean)).toHaveLength(5);
    const key = creditKey(NOW, keyPrefix);
    expect(await redis.get(key)).toBe('5'); // refused reservations are not counted
    const pttl = await redis.pttl(key);
    expect(pttl).toBeGreaterThan(CREDIT_KEY_TTL_MS - 5_000);
    expect(pttl).toBeLessThanOrEqual(CREDIT_KEY_TTL_MS);
  });

  it('over the cap, getOrFetch makes no Serper call and fails with SERPER_DAILY_CAP_REACHED (not retried)', async () => {
    const serp = store({ dailyCap: 1 });
    await serp.getOrFetch('rank:665f1c2e9b1d4a0012345678:2026-11-29T00', async () => SERP);
    const fetch = vi.fn(async () => SERP);

    const err = await serp.getOrFetch(RUN, fetch).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'SERPER_DAILY_CAP_REACHED', retryable: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a cached run needs no credit, even over the cap', async () => {
    const keyPrefix = `${prefix}${randomUUID()}:`;
    await redis.set(serpCacheKey(RUN, keyPrefix), JSON.stringify(SERP), 'EX', 60);
    const fetch = vi.fn(async () => SERP);
    const serp = store({ keyPrefix, dailyCap: 1 });
    await serp.reserveCredit(); // use up the cap

    expect(await serp.getOrFetch(RUN, fetch)).toEqual(SERP);
    expect(fetch).not.toHaveBeenCalled();
  });
});
