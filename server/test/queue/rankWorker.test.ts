import { randomUUID } from 'node:crypto';
import { UnrecoverableError } from 'bullmq';
import { ObjectId } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureRankIndexes, KEYWORDS_COLLECTION, RANKINGS_COLLECTION } from '../../src/db/mongo.js';
import {
  createKeywordRepository,
  type KeywordDocument,
  type KeywordRepository,
} from '../../src/models/keywordRepository.js';
import type { RankRunCommitter } from '../../src/models/rankRunCommit.js';
import {
  connectRanking,
  type ConnectedRanking,
  type RankingOptions,
} from '../../src/queue/ranking.js';
import { closeRedis, connectRedis, createRedis } from '../../src/queue/redis.js';
import { RANK_JOB, TICK_JOB } from '../../src/queue/rankQueue.js';
import { handleRankJob, type RankJobHandlerDeps } from '../../src/queue/rankWorker.js';
import type { RankRunDeps } from '../../src/rank/processRankRun.js';
import { SerperError, type SerperClient, type SerpResult } from '../../src/rank/serperClient.js';
import { SerpStoreError, type SerpStore } from '../../src/rank/serpStore.js';
import { rankRunIds } from '../../src/rank/slots.js';
import {
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryReplSet,
  type MemoryMongo,
} from '../helpers/memoryMongo.js';
import { assertLocalRedisUrl, startRedisProxy, TEST_REDIS_URL } from '../helpers/redis.js';

const SLOT_06 = new Date('2026-11-29T06:00:00.000Z');
const SERP: SerpResult = {
  organic: [{ position: 1, link: 'https://www.example.com/shoes', title: 'Ours' }],
};
const API_KEY = 'test-serper-key-1234567890abcdef';

describe('handleRankJob: retry and job-id decisions (no Redis needed)', () => {
  const KEYWORD_HEX = '665f1c2e9b1d4a0012345678';
  const { runId, jobId } = rankRunIds(KEYWORD_HEX, SLOT_06, 6);
  const rankJob = (overrides: Partial<{ id: string; data: unknown }> = {}) => ({
    id: jobId,
    name: RANK_JOB,
    data: { keywordId: KEYWORD_HEX, runId, slotStart: '2026-11-29T06' },
    attemptsMade: 0,
    ...overrides,
  });

  function setup(search: SerperClient['search'] = async () => SERP) {
    const keywords = {
      acquireLease: vi.fn(async () => ({
        keywordId: new ObjectId(KEYWORD_HEX),
        runId,
        token: 'token',
        keyword: {
          term: 'shoes',
          country: 'us',
          targetDomain: 'example.com',
          userId: new ObjectId(),
        },
      })),
      renewLease: vi.fn(async () => true),
      releaseLease: vi.fn(async () => true),
    } as unknown as KeywordRepository;
    const serp: SerpStore = {
      getCached: async () => null,
      reserveCredit: async () => true,
      getOrFetch: async (_runId, fetch) => fetch(),
    };
    const commit: RankRunCommitter = { commitRun: vi.fn(async () => 'committed' as const) };
    const run: RankRunDeps = {
      keywords,
      commit,
      serp,
      serper: { search: vi.fn(search) },
      intervalHours: 6,
      now: () => new Date('2026-11-29T06:10:00.000Z'),
      logError: vi.fn(),
    };
    const deps: RankJobHandlerDeps = { run, enqueue: vi.fn(async () => 2), log: vi.fn() };
    return { deps, keywords, run };
  }

  it('a tick enqueues the due keywords', async () => {
    const { deps } = setup();
    expect(
      await handleRankJob({ id: 'x', name: TICK_JOB, data: {}, attemptsMade: 0 }, deps),
    ).toEqual({
      due: 2,
    });
    expect(deps.enqueue).toHaveBeenCalledTimes(1);
  });

  it('runs a rank job and returns its outcome', async () => {
    const { deps } = setup();
    expect(await handleRankJob(rankJob(), deps)).toMatchObject({
      status: 'completed',
      position: 1,
    });
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining(jobId));
  });

  it('an unknown job name is not retried', async () => {
    const { deps } = setup();
    await expect(
      handleRankJob({ id: 'x', name: 'other', data: {}, attemptsMade: 0 }, deps),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('invalid job data is not retried', async () => {
    const { deps, keywords } = setup();
    const err = await handleRankJob(rankJob({ data: { keywordId: 'nope' } }), deps).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(UnrecoverableError);
    expect((err as Error).message).toMatch(/^INVALID_JOB: /);
    expect(keywords.acquireLease).not.toHaveBeenCalled();
  });

  it('a job id that does not match its keyword and slot is not retried (and does nothing)', async () => {
    const { deps, keywords } = setup();
    const err = await handleRankJob(rankJob({ id: 'rank-something-else' }), deps).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(UnrecoverableError);
    expect((err as Error).message).toContain('job id does not match');
    expect(keywords.acquireLease).not.toHaveBeenCalled();
  });

  it('a permanent Serper error (bad key) becomes UnrecoverableError, without the key', async () => {
    const { deps, keywords } = setup(async () => {
      throw new SerperError('SERPER_AUTH', 'Serper rejected the API key', { status: 401 });
    });
    const err = await handleRankJob(rankJob(), deps).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnrecoverableError);
    expect((err as Error).message).toBe('SERPER_AUTH: Serper rejected the API key');
    expect((err as Error).message).not.toContain(API_KEY);
    expect(keywords.releaseLease).toHaveBeenCalled();
  });

  it('a temporary error is rethrown as-is, so BullMQ retries it', async () => {
    const original = new SerperError('SERPER_UNAVAILABLE', 'Serper is unavailable (HTTP 503)');
    const { deps } = setup(async () => {
      throw original;
    });
    await expect(handleRankJob(rankJob(), deps)).rejects.toBe(original);
  });

  it('a busy lock is retried; the daily cap is a skip, not an error', async () => {
    const busy = setup();
    busy.run.serp.getOrFetch = async () => {
      throw new SerpStoreError('SERP_LOCK_TIMEOUT', 'busy');
    };
    await expect(handleRankJob(rankJob(), busy.deps)).rejects.toBeInstanceOf(SerpStoreError);

    const capped = setup();
    capped.run.serp.getOrFetch = async () => {
      throw new SerpStoreError('SERPER_DAILY_CAP_REACHED', 'cap');
    };
    expect(await handleRankJob(rankJob(), capped.deps)).toEqual({
      status: 'skipped',
      reason: 'daily_cap',
    });
  });
});

describe.skipIf(!TEST_REDIS_URL)(
  'rank worker lifecycle against a real local Redis (TEST_REDIS_URL)',
  { timeout: 30_000 },
  () => {
    const alice = { userId: new ObjectId() };
    // A clock that starts at 06:07 UTC on a fixed day and runs at real speed: slots are
    // deterministic, while leases and BullMQ's timers still see time pass.
    const realStart = Date.now();
    const now = () => new Date(Date.parse('2026-11-29T06:07:00.000Z') + (Date.now() - realStart));
    let mongo: MemoryMongo;
    let keywords: KeywordRepository;
    const open: ConnectedRanking[] = [];
    const prefixes = new Set<string>();
    const rows = () => mongo.db.collection(RANKINGS_COLLECTION);
    const keywordDocs = () => mongo.db.collection<KeywordDocument>(KEYWORDS_COLLECTION);

    beforeAll(async () => {
      assertLocalRedisUrl(TEST_REDIS_URL as string);
      mongo = await startMemoryReplSet();
      await ensureRankIndexes(mongo.db);
      keywords = createKeywordRepository(mongo.db, { now });
    }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

    afterAll(async () => {
      for (const ranking of open) await ranking.close();
      // Delete every key these tests wrote (queues, SERP cache, locks, credit counters).
      const redis = createRedis(TEST_REDIS_URL as string);
      await connectRedis(redis);
      for (const prefix of prefixes) {
        const keys = await redis.keys(`${prefix}*`);
        if (keys.length > 0) await redis.del(...keys);
      }
      await closeRedis(redis);
      await mongo?.stop();
    });

    beforeEach(async () => {
      await keywordDocs().deleteMany({});
      await rows().deleteMany({});
    });

    async function connect(
      search: SerperClient['search'],
      overrides: Partial<RankingOptions> = {},
    ) {
      const serper = { search: vi.fn(search) };
      // A unique prefix for every Redis key (queue, SERP cache, lock, credits), deleted afterwards.
      const keyPrefix = overrides.keyPrefix ?? `seo-test-${randomUUID()}`;
      prefixes.add(keyPrefix);
      const log = vi.fn();
      const logError = vi.fn();
      const ranking = await connectRanking({
        mongo: { client: mongo.client, db: mongo.db, close: async () => {} },
        options: {
          redisUrl: TEST_REDIS_URL as string,
          serperApiKey: API_KEY,
          intervalHours: 6,
          dailyCap: 50,
          createSerper: () => serper,
          // Fast for tests: no rate limit, short polls, short retry backoff.
          workerOptions: { limiter: { max: 100, duration: 1_000 }, drainDelay: 1 },
          backoffMs: 100,
          now,
          ...overrides,
          keyPrefix,
        },
        log,
        logError,
      });
      open.push(ranking);
      return { ranking, serper, log, logError };
    }

    const newKeyword = () =>
      keywords.create(alice, { term: 'running shoes', targetDomain: 'example.com', country: 'us' });
    const jobIdOf = (keyword: KeywordDocument) =>
      rankRunIds(keyword._id.toHexString(), SLOT_06, 6).jobId;
    const UNTIL = { timeout: 15_000, interval: 50 };

    it('processes a keyword end to end: startup tick → worker → stored snapshot', async () => {
      const keyword = await newKeyword();
      const { ranking, serper, log } = await connect(async () => SERP);
      await ranking.start();

      await vi.waitFor(async () => expect(await rows().countDocuments()).toBe(1), UNTIL);
      expect(serper.search).toHaveBeenCalledTimes(1);
      expect(await rows().findOne()).toMatchObject({ keywordId: keyword._id, position: 1 });
      const job = await ranking.queue.getJob(jobIdOf(keyword));
      await vi.waitFor(async () => expect(await job?.isCompleted()).toBe(true), UNTIL);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('Rank tracking started'));
      await ranking.close();
    });

    it('a temporary failure is retried by BullMQ with the same runId', async () => {
      const keyword = await newKeyword();
      let calls = 0;
      const { ranking } = await connect(async () => {
        if (++calls === 1)
          throw new SerperError('SERPER_UNAVAILABLE', 'Serper is unavailable (HTTP 503)');
        return SERP;
      });
      await ranking.start();

      await vi.waitFor(async () => expect(await rows().countDocuments()).toBe(1), UNTIL);
      const job = (await ranking.queue.getJob(jobIdOf(keyword)))!;
      await vi.waitFor(async () => expect(await job.isCompleted()).toBe(true), UNTIL);
      const done = (await ranking.queue.getJob(jobIdOf(keyword)))!;
      expect(done.attemptsMade).toBe(2);
      expect(calls).toBe(2);
      expect((await rows().findOne())?.runId).toBe((done.data as { runId: string }).runId);
      await ranking.close();
    });

    it('a permanent failure fails the job at once (1 attempt) and frees the lease', async () => {
      const keyword = await newKeyword();
      const { ranking, serper } = await connect(async () => {
        throw new SerperError('SERPER_AUTH', 'Serper rejected the API key', { status: 401 });
      });
      await ranking.start();

      await vi.waitFor(async () => {
        expect(await (await ranking.queue.getJob(jobIdOf(keyword)))?.isFailed()).toBe(true);
      }, UNTIL);
      const job = (await ranking.queue.getJob(jobIdOf(keyword)))!;
      expect(job.attemptsMade).toBe(1);
      expect(job.failedReason).toBe('SERPER_AUTH: Serper rejected the API key');
      expect(serper.search).toHaveBeenCalledTimes(1);
      expect(await rows().countDocuments()).toBe(0);
      expect((await keywordDocs().findOne({ _id: keyword._id }))?.claimRunId).toBeNull();
      await ranking.close();
    });

    it('a second tick in the same slot adds no job and makes no call', async () => {
      await newKeyword();
      const { ranking, serper } = await connect(async () => SERP);
      await ranking.start();
      await vi.waitFor(async () => expect(await rows().countDocuments()).toBe(1), UNTIL);

      await ranking.tick(); // the keyword is no longer due; and the job id is taken anyway
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(serper.search).toHaveBeenCalledTimes(1);
      expect(await rows().countDocuments()).toBe(1);
      await ranking.close();
    });

    it('graceful shutdown waits for the active job to finish', async () => {
      await newKeyword();
      let answer!: (result: SerpResult) => void;
      const { ranking, serper } = await connect(() => new Promise((resolve) => (answer = resolve)));
      await ranking.start();
      await vi.waitFor(() => expect(serper.search).toHaveBeenCalledTimes(1), UNTIL);

      let stopped = false;
      const stopping = ranking.stopWorker(Date.now() + 10_000).then((result) => {
        stopped = true;
        return result;
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(stopped).toBe(false); // still waiting for the job

      answer(SERP);
      expect(await stopping).toEqual({ jobsCutOff: false });
      expect(await rows().countDocuments()).toBe(1); // the job finished and was stored
      await ranking.close();
    });

    it('a job cut off at the shutdown deadline is recovered after a restart (stalled-job check)', async () => {
      const keyword = await newKeyword();
      const keyPrefix = `seo-test-${randomUUID()}`;

      // Process A: its Serper call never returns, and shutdown cuts the job off.
      const first = await connect(() => new Promise<SerpResult>(() => {}), {
        keyPrefix,
        serpLockOptions: { lockTtlMs: 1_000, lockWaitMs: 1_500, lockPollMs: 50 },
        workerOptions: {
          limiter: { max: 100, duration: 1_000 },
          drainDelay: 1,
          lockDuration: 1_000,
          // BullMQ runs the stalled-job check at most once per stalledInterval across all
          // workers (a shared Redis key), so A must use the short interval too.
          stalledInterval: 300,
        },
      });
      await first.ranking.start();
      await vi.waitFor(() => expect(first.serper.search).toHaveBeenCalledTimes(1), UNTIL);
      expect(await first.ranking.stopWorker(Date.now() + 200)).toEqual({ jobsCutOff: true });
      await first.ranking.close();
      expect(await rows().countDocuments()).toBe(0);
      // A's attempt still holds the lease.
      expect((await keywordDocs().findOne({ _id: keyword._id }))?.claimRunId).not.toBeNull();

      // Process B starts on the same queue: its stalled-job check finds A's job and puts it
      // back in the queue. B takes over the lease (same run), calls Serper and completes the
      // run. (A died holding the SERP single-flight lock; until it expires, B's attempt waits
      // and times out retryably, and BullMQ's retry then succeeds.)
      const second = await connect(async () => SERP, {
        keyPrefix,
        serpLockOptions: { lockTtlMs: 1_000, lockWaitMs: 1_500, lockPollMs: 50 },
        workerOptions: {
          limiter: { max: 100, duration: 1_000 },
          drainDelay: 1,
          lockDuration: 1_000,
          stalledInterval: 300,
        },
      });
      await second.ranking.start();

      await vi.waitFor(async () => expect(await rows().countDocuments()).toBe(1), UNTIL);
      expect(second.serper.search).toHaveBeenCalledTimes(1);
      // The row is stored inside the job; BullMQ marks the job completed (and counts the
      // attempt) a moment later, so wait for that before reading attemptsMade.
      await vi.waitFor(async () => {
        expect(await (await second.ranking.queue.getJob(jobIdOf(keyword)))?.isCompleted()).toBe(
          true,
        );
      }, UNTIL);
      const recovered = (await second.ranking.queue.getJob(jobIdOf(keyword)))!;
      // 1 attempt if A's SERP lock had already expired when B picked the job up, 2 if B first
      // waited for it and timed out (a retryable SERP_LOCK_TIMEOUT). Either way: 1 call, 1 row.
      expect(recovered.attemptsMade).toBeGreaterThanOrEqual(1);
      expect(recovered.attemptsMade).toBeLessThanOrEqual(2);
      expect(await keywordDocs().findOne({ _id: keyword._id })).toMatchObject({
        lastRunId: rankRunIds(keyword._id.toHexString(), SLOT_06, 6).runId,
        claimRunId: null,
      });
      await second.ranking.close();
    });

    it('closing twice, or stopping before start, is safe', async () => {
      const { ranking } = await connect(async () => SERP);
      expect(await ranking.stopWorker(Date.now())).toEqual({ jobsCutOff: false });
      await ranking.close();
      await ranking.close();
    });

    it('if the second Redis connection fails, the first is closed and nothing leaks', async () => {
      // A proxy in front of the test Redis forwards the first connection (connectRanking's
      // queue connection, which works) and refuses the second (the worker's), the way Redis
      // refuses clients over its maxclients limit.
      const proxy = await startRedisProxy(TEST_REDIS_URL as string, { forwardLimit: 1 });
      try {
        const err = await connectRanking({
          mongo: { client: mongo.client, db: mongo.db, close: async () => {} },
          options: {
            redisUrl: proxy.url,
            serperApiKey: API_KEY,
            intervalHours: 6,
            dailyCap: 50,
            createSerper: () => ({ search: vi.fn() }),
            keyPrefix: `seo-test-${randomUUID()}`,
          },
          log: vi.fn(),
          logError: vi.fn(),
        }).catch((e: unknown) => e);

        expect(err).toMatchObject({
          code: 'REDIS_UNAVAILABLE',
          message: 'Could not connect to Redis',
        });
        expect(proxy.accepted()).toBe(2); // two connection attempts: the queue's, then the worker's
        expect(proxy.bytesForwarded()).toBeGreaterThan(0); // the first really talked to Redis

        // The first connection is closed again, all the way to the real Redis...
        await vi.waitFor(() => expect(proxy.openToRedis()).toBe(0), { timeout: 5_000 });
        // ...the refused one doesn't keep reconnecting in the background...
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        expect(proxy.accepted()).toBe(2);
        // ...and no socket of ours is left open on either side.
        expect(proxy.openSockets()).toBe(0);
      } finally {
        await proxy.close();
      }
    });
  },
);
