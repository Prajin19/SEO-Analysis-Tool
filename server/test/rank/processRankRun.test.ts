import { randomUUID } from 'node:crypto';
import { ObjectId } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureRankIndexes, KEYWORDS_COLLECTION, RANKINGS_COLLECTION } from '../../src/db/mongo.js';
import {
  createKeywordRepository,
  type KeywordDocument,
  type KeywordRepository,
} from '../../src/models/keywordRepository.js';
import { createRankingRepository } from '../../src/models/rankingRepository.js';
import { createRankRunCommitter, type RankRunCommitter } from '../../src/models/rankRunCommit.js';
import { closeRedis, connectRedis, createRedis } from '../../src/queue/redis.js';
import {
  isRetryable,
  processRankRun,
  RankRunError,
  type RankJobData,
  type RankRunDeps,
} from '../../src/rank/processRankRun.js';
import { SerperError, type SerperClient, type SerpResult } from '../../src/rank/serperClient.js';
import { createSerpStore, SerpStoreError, type SerpStore } from '../../src/rank/serpStore.js';
import { formatSlot, rankRunIds } from '../../src/rank/slots.js';
import { createFakeSerpStore } from '../helpers/fakeSerpStore.js';
import {
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryReplSet,
  type MemoryMongo,
} from '../helpers/memoryMongo.js';
import { assertLocalRedisUrl, TEST_REDIS_URL } from '../helpers/redis.js';

const SLOT_06 = new Date('2026-11-29T06:00:00.000Z');
const SLOT_12 = new Date('2026-11-29T12:00:00.000Z');
const T0 = new Date('2026-11-29T06:10:00.000Z');
const MINUTE = 60_000;
const alice = { userId: new ObjectId() };

/** The search results every fake Serper call returns: example.com ranks 2nd. */
const SERP: SerpResult = {
  organic: [
    { position: 1, link: 'https://competitor.com/shoes', title: 'Competitor' },
    { position: 2, link: 'https://blog.example.com/best-shoes', title: 'Ours' },
    { position: 3, link: 'https://www.example.com/shoes', title: 'Ours again' },
  ],
};

/** A process that "dies" at some point: no clean-up runs after it. */
class Crash extends Error {}

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

describe('processRankRun (in-memory replica set + in-memory SERP store)', () => {
  let mongo: MemoryMongo;
  let keywords: KeywordRepository;
  let committer: RankRunCommitter;
  let clock: Date;
  let serpStore: ReturnType<typeof createFakeSerpStore>;
  let serper: { search: ReturnType<typeof vi.fn<SerperClient['search']>> };
  const now = () => clock;
  const keywordDocs = () => mongo.db.collection<KeywordDocument>(KEYWORDS_COLLECTION);
  const rows = () => mongo.db.collection(RANKINGS_COLLECTION);
  const keywordDoc = async (id: ObjectId) => keywordDocs().findOne({ _id: id });

  beforeAll(async () => {
    mongo = await startMemoryReplSet();
    await ensureRankIndexes(mongo.db);
    keywords = createKeywordRepository(mongo.db, { now: () => new Date('2026-11-29T05:00:00Z') });
    const rankings = createRankingRepository(mongo.db, { now });
    committer = createRankRunCommitter({ client: mongo.client, keywords, rankings, now });
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

  afterAll(() => mongo?.stop());

  beforeEach(async () => {
    await keywordDocs().deleteMany({});
    await rows().deleteMany({});
    clock = T0;
    serpStore = createFakeSerpStore();
    serper = { search: vi.fn<SerperClient['search']>(async () => SERP) };
  });

  const deps = (overrides: Partial<RankRunDeps> = {}): RankRunDeps => ({
    keywords,
    commit: committer,
    serp: serpStore.store,
    serper,
    intervalHours: 6,
    now,
    logError: vi.fn(),
    ...overrides,
  });

  async function newKeyword() {
    return keywords.create(alice, {
      term: 'best running shoes',
      targetDomain: 'example.com',
      country: 'gb',
    });
  }

  function jobFor(keyword: KeywordDocument, slot = SLOT_06): RankJobData {
    const keywordId = keyword._id.toHexString();
    return { keywordId, runId: rankRunIds(keywordId, slot, 6).runId, slotStart: formatSlot(slot) };
  }

  /** The keyword's lease and progress fields. */
  async function leaseOf(id: ObjectId) {
    const doc = await keywordDoc(id);
    return { claimRunId: doc?.claimRunId, claimToken: doc?.claimToken, lastRunId: doc?.lastRunId };
  }

  /** A keywords repository whose lease is never released: a process that died. */
  const dying = (overrides: Partial<KeywordRepository> = {}): KeywordRepository => ({
    ...keywords,
    releaseLease: async () => false,
    ...overrides,
  });

  describe('success', () => {
    it('checks the keyword once, stores one snapshot and completes the run', async () => {
      const keyword = await newKeyword();
      const job = jobFor(keyword);

      expect(await processRankRun(job, deps())).toEqual({
        status: 'completed',
        position: 2,
        url: 'https://blog.example.com/best-shoes',
        fromCache: false,
      });
      expect(serper.search).toHaveBeenCalledTimes(1);
      expect(serper.search).toHaveBeenCalledWith({ query: 'best running shoes', country: 'gb' });
      expect(serpStore.creditsUsed()).toBe(1);
      expect(serpStore.cache.get(job.runId)).toEqual(SERP);

      expect(
        await rows()
          .find({}, { projection: { _id: 0 } })
          .toArray(),
      ).toEqual([
        {
          runId: job.runId,
          keywordId: keyword._id,
          userId: alice.userId,
          slotStart: SLOT_06,
          checkedAt: T0,
          position: 2,
          url: 'https://blog.example.com/best-shoes',
          pagesAbove: [{ position: 1, url: 'https://competitor.com/shoes' }],
          createdAt: T0,
        },
      ]);
      expect(await keywordDoc(keyword._id)).toMatchObject({
        lastRunId: job.runId,
        lastPosition: 2,
        lastCheckedAt: T0,
        nextCheckAt: SLOT_12,
        claimRunId: null,
        claimToken: null,
        claimedAt: null,
      });
    });

    it('stores a null position when the domain is not in the results', async () => {
      const keyword = await newKeyword();
      serper.search.mockResolvedValue({ organic: [SERP.organic[0]!] });

      expect(await processRankRun(jobFor(keyword), deps())).toMatchObject({
        status: 'completed',
        position: null,
        url: null,
      });
      expect(await rows().findOne()).toMatchObject({
        position: null,
        url: null,
        pagesAbove: [{ position: 1, url: 'https://competitor.com/shoes' }],
      });
    });

    it('a finished run is not run again (the same job delivered twice)', async () => {
      const keyword = await newKeyword();
      await processRankRun(jobFor(keyword), deps());
      clock = new Date(T0.getTime() + MINUTE);

      expect(await processRankRun(jobFor(keyword), deps())).toEqual({
        status: 'skipped',
        reason: 'not_acquired',
      });
      expect(serper.search).toHaveBeenCalledTimes(1);
      expect(await rows().countDocuments()).toBe(1);
    });
  });

  describe('cache hits', () => {
    it('uses a cached response for the run: no Serper call and no credit', async () => {
      const keyword = await newKeyword();
      const job = jobFor(keyword);
      serpStore.cache.set(job.runId, SERP);

      expect(await processRankRun(job, deps())).toMatchObject({
        status: 'completed',
        fromCache: true,
      });
      expect(serper.search).not.toHaveBeenCalled();
      expect(serpStore.creditsUsed()).toBe(0);
      expect(await rows().countDocuments()).toBe(1);
    });

    it('a retry after the slot ended keeps its runId and finishes from the cache', async () => {
      const keyword = await newKeyword();
      const job = jobFor(keyword);
      serpStore.cache.set(job.runId, SERP);
      clock = new Date('2026-11-29T12:30:00.000Z'); // the 06:00 slot is over

      expect(await processRankRun(job, deps())).toMatchObject({
        status: 'completed',
        fromCache: true,
      });
      expect(serper.search).not.toHaveBeenCalled();
      expect(await rows().findOne()).toMatchObject({ runId: job.runId, slotStart: SLOT_06 });
      // The 12:00 slot hasn't been checked yet, so the keyword is due again right away.
      expect((await keywordDoc(keyword._id))?.nextCheckAt).toEqual(SLOT_12);
    });

    it('a retry after the slot ended, with no cached response, is skipped with no Serper call', async () => {
      const keyword = await newKeyword();
      clock = new Date('2026-11-29T12:30:00.000Z');

      expect(await processRankRun(jobFor(keyword), deps())).toEqual({
        status: 'skipped',
        reason: 'slot_over_no_cache',
      });
      expect(serper.search).not.toHaveBeenCalled();
      expect(serpStore.creditsUsed()).toBe(0);
      expect(await rows().countDocuments()).toBe(0);
      expect(await leaseOf(keyword._id)).toEqual({
        claimRunId: null,
        claimToken: null,
        lastRunId: null,
      });
    });
  });

  describe('skips', () => {
    it('skips a keyword that is not due, or whose lease another run holds', async () => {
      const keyword = await newKeyword();
      await keywordDocs().updateOne({ _id: keyword._id }, { $set: { nextCheckAt: SLOT_12 } });
      expect(await processRankRun(jobFor(keyword), deps())).toEqual({
        status: 'skipped',
        reason: 'not_acquired',
      });

      const other = await keywords.create(alice, {
        term: 'x',
        targetDomain: 'example.com',
        country: 'us',
      });
      const otherRun = rankRunIds(
        other._id.toHexString(),
        new Date('2026-11-29T00:00:00Z'),
        6,
      ).runId;
      await keywords.acquireLease(other._id, otherRun, T0); // an older run still holds it
      expect(await processRankRun(jobFor(other), deps())).toEqual({
        status: 'skipped',
        reason: 'not_acquired',
      });
      expect((await keywordDoc(other._id))?.claimRunId).toBe(otherRun); // untouched
      expect(serper.search).not.toHaveBeenCalled();
    });

    it('skips a job for a slot that has not started yet', async () => {
      const keyword = await newKeyword();
      expect(await processRankRun(jobFor(keyword, SLOT_12), deps())).toEqual({
        status: 'skipped',
        reason: 'slot_not_started',
      });
      expect((await keywordDoc(keyword._id))?.claimRunId).toBeNull();
    });

    it('over the daily cap: skipped, no Serper call, lease released', async () => {
      const keyword = await newKeyword();
      serpStore = createFakeSerpStore({ dailyCap: 0 });

      expect(await processRankRun(jobFor(keyword), deps())).toEqual({
        status: 'skipped',
        reason: 'daily_cap',
      });
      expect(serper.search).not.toHaveBeenCalled();
      expect(await leaseOf(keyword._id)).toEqual({
        claimRunId: null,
        claimToken: null,
        lastRunId: null,
      });
    });
  });

  describe('invalid jobs (not retried)', () => {
    const KEYWORD_HEX = '665f1c2e9b1d4a0012345678';
    const good = () => ({
      keywordId: KEYWORD_HEX,
      runId: `rank:${KEYWORD_HEX}:2026-11-29T06`,
      slotStart: '2026-11-29T06',
    });

    it.each([
      ['not an object', null],
      ['a missing runId', { ...good(), runId: undefined }],
      ['an upper-case keywordId', { ...good(), keywordId: KEYWORD_HEX.toUpperCase() }],
      ['a malformed slot', { ...good(), slotStart: '2026-11-29 06:00' }],
      ['an impossible slot', { ...good(), slotStart: '2026-02-30T06' }],
      [
        'a slot off the 6-hour grid',
        { ...good(), slotStart: '2026-11-29T07', runId: `rank:${KEYWORD_HEX}:2026-11-29T07` },
      ],
      ['a runId for another slot', { ...good(), runId: `rank:${KEYWORD_HEX}:2026-11-29T00` }],
      [
        'a runId for another keyword',
        { ...good(), runId: 'rank:665f1c2e9b1d4a00123456ff:2026-11-29T06' },
      ],
      [
        'the BullMQ jobId instead of the runId',
        { ...good(), runId: `rank-${KEYWORD_HEX}-2026-11-29T06` },
      ],
    ])('rejects %s with INVALID_JOB, touching nothing', async (_label, data) => {
      const err = await processRankRun(data, deps()).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(RankRunError);
      expect(err).toMatchObject({ code: 'INVALID_JOB', retryable: false });
      expect(isRetryable(err)).toBe(false);
      expect(serper.search).not.toHaveBeenCalled();
    });
  });

  describe('failures', () => {
    it('a temporary Serper error releases the lease and is retried; the retry succeeds', async () => {
      const keyword = await newKeyword();
      serper.search.mockRejectedValueOnce(
        new SerperError('SERPER_UNAVAILABLE', 'Serper is unavailable (HTTP 503)', { status: 503 }),
      );

      const err = await processRankRun(jobFor(keyword), deps()).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: 'SERPER_UNAVAILABLE' });
      expect(isRetryable(err)).toBe(true);
      expect(await leaseOf(keyword._id)).toEqual({
        claimRunId: null,
        claimToken: null,
        lastRunId: null,
      });
      expect(await rows().countDocuments()).toBe(0);
      expect((await keywordDoc(keyword._id))?.nextCheckAt.getTime()).toBeLessThanOrEqual(
        T0.getTime(),
      );

      clock = new Date(T0.getTime() + 30_000); // BullMQ's first backoff
      expect(await processRankRun(jobFor(keyword), deps())).toMatchObject({ status: 'completed' });
      expect(serper.search).toHaveBeenCalledTimes(2);
      expect(await rows().countDocuments()).toBe(1);
    });

    it('a bad API key (401) releases the lease and is not retried', async () => {
      const keyword = await newKeyword();
      serper.search.mockRejectedValue(
        new SerperError('SERPER_AUTH', 'Serper rejected the API key'),
      );

      const err = await processRankRun(jobFor(keyword), deps()).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: 'SERPER_AUTH' });
      expect(isRetryable(err)).toBe(false);
      expect((await keywordDoc(keyword._id))?.claimRunId).toBeNull();
      expect(await rows().countDocuments()).toBe(0);
    });

    it('a busy single-flight lock is retried', async () => {
      const keyword = await newKeyword();
      const busy: SerpStore = {
        ...serpStore.store,
        getOrFetch: async () => {
          throw new SerpStoreError('SERP_LOCK_TIMEOUT', 'busy');
        },
      };
      const err = await processRankRun(jobFor(keyword), deps({ serp: busy })).catch(
        (e: unknown) => e,
      );
      expect(isRetryable(err)).toBe(true);
      expect((await keywordDoc(keyword._id))?.claimRunId).toBeNull();
    });

    it('a database error during the commit releases the lease and is retried', async () => {
      const keyword = await newKeyword();
      const failing: RankRunCommitter = {
        commitRun: async () => {
          throw new Error('connection reset');
        },
      };
      const err = await processRankRun(jobFor(keyword), deps({ commit: failing })).catch(
        (e: unknown) => e,
      );
      expect(isRetryable(err)).toBe(true);
      expect((await keywordDoc(keyword._id))?.claimRunId).toBeNull();
      expect(await rows().countDocuments()).toBe(0);
    });

    it('a run that takes too long stops before committing (RUN_TIMEOUT) and the retry uses the cache', async () => {
      const keyword = await newKeyword();
      serper.search.mockImplementationOnce(async () => {
        clock = new Date(T0.getTime() + 3 * MINUTE); // the call hangs for 3 minutes
        return SERP;
      });

      const err = await processRankRun(jobFor(keyword), deps()).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: 'RUN_TIMEOUT', retryable: true });
      expect(await rows().countDocuments()).toBe(0);
      expect((await keywordDoc(keyword._id))?.claimRunId).toBeNull();

      expect(await processRankRun(jobFor(keyword), deps())).toMatchObject({
        status: 'completed',
        fromCache: true,
      });
      expect(serper.search).toHaveBeenCalledTimes(1);
    });
  });

  describe('lease loss and superseded attempts', () => {
    it('a lease lost before the Serper call: stops with no call, no row, and leaves the new holder alone', async () => {
      const keyword = await newKeyword();
      const job = jobFor(keyword);
      let newHolder: string | undefined;
      const stolen = dying({
        renewLease: async (lease, at) => {
          newHolder = (await keywords.acquireLease(lease.keywordId, lease.runId, at))?.token;
          return keywords.renewLease(lease, at);
        },
      });

      expect(await processRankRun(job, deps({ keywords: stolen }))).toEqual({
        status: 'skipped',
        reason: 'lease_lost',
      });
      expect(serper.search).not.toHaveBeenCalled();
      expect(serpStore.creditsUsed()).toBe(0);
      expect(await rows().countDocuments()).toBe(0);
      expect((await keywordDoc(keyword._id))?.claimToken).toBe(newHolder);
    });

    it('a lease lost after the Serper call: stores nothing; the new holder finishes from the cache', async () => {
      const keyword = await newKeyword();
      const job = jobFor(keyword);
      serper.search.mockImplementationOnce(async () => {
        // Another attempt of the same run takes over while we wait for Serper.
        await keywords.acquireLease(keyword._id, job.runId, clock);
        return SERP;
      });

      expect(await processRankRun(job, deps())).toEqual({
        status: 'skipped',
        reason: 'lease_lost',
      });
      expect(await rows().countDocuments()).toBe(0);
      expect((await keywordDoc(keyword._id))?.claimRunId).toBe(job.runId); // not released by us

      expect(await processRankRun(job, deps())).toMatchObject({
        status: 'completed',
        fromCache: true,
      });
      expect(serper.search).toHaveBeenCalledTimes(1);
      expect(await rows().countDocuments()).toBe(1);
    });

    it('a superseded attempt cannot persist its result, even when it finishes first', async () => {
      const keyword = await newKeyword();
      const job = jobFor(keyword);
      const serperAnswer = deferred<SerpResult>();
      serper.search.mockImplementationOnce(() => serperAnswer.promise);

      // Attempt A is waiting for Serper when attempt B (a retry of the same run) takes over.
      const attemptA = processRankRun(job, deps());
      await vi.waitFor(() => expect(serper.search).toHaveBeenCalledTimes(1));
      clock = new Date(T0.getTime() + MINUTE);
      const attemptB = processRankRun(job, deps());
      await vi.waitFor(async () => {
        const lease = await leaseOf(keyword._id);
        expect(lease.claimToken).not.toBeNull();
        expect((await keywordDoc(keyword._id))?.claimedAt).toEqual(clock);
      });

      serperAnswer.resolve(SERP); // A gets its answer first, but its lease is gone
      expect(await attemptA).toEqual({ status: 'skipped', reason: 'lease_lost' });
      expect(await attemptB).toMatchObject({ status: 'completed' });
      expect(serper.search).toHaveBeenCalledTimes(1);
      expect(await rows().find().toArray()).toEqual([
        expect.objectContaining({ runId: job.runId, checkedAt: clock }),
      ]);
    });

    it('two processors on the same run at once → 1 Serper call and 1 row', async () => {
      const keyword = await newKeyword();
      const job = jobFor(keyword);
      serper.search.mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return SERP;
      });

      const outcomes = await Promise.all([
        processRankRun(job, deps()),
        processRankRun(job, deps()),
      ]);
      expect(outcomes.filter((o) => o.status === 'completed')).toHaveLength(1);
      expect(serper.search).toHaveBeenCalledTimes(1);
      expect(await rows().countDocuments()).toBe(1);
      expect((await keywordDoc(keyword._id))?.lastRunId).toBe(job.runId);
    });

    it('an inconsistent leftover row for the run: nothing is overwritten, the lease is released', async () => {
      const keyword = await newKeyword();
      const job = jobFor(keyword);
      await rows().insertOne({ runId: job.runId, keywordId: keyword._id, position: 1 });

      expect(await processRankRun(job, deps())).toEqual({
        status: 'skipped',
        reason: 'already_stored',
      });
      expect(
        await rows()
          .find({}, { projection: { _id: 0 } })
          .toArray(),
      ).toEqual([{ runId: job.runId, keywordId: keyword._id, position: 1 }]);
      expect(await leaseOf(keyword._id)).toEqual({
        claimRunId: null,
        claimToken: null,
        lastRunId: null,
      });
    });
  });

  describe('crashes and retries: always exactly 1 Serper call and 1 row', () => {
    async function crashThenRetry(crashing: Partial<RankRunDeps>) {
      const keyword = await newKeyword();
      const job = jobFor(keyword);
      await expect(processRankRun(job, deps(crashing))).rejects.toBeInstanceOf(Crash);
      clock = new Date(T0.getTime() + 30_000); // the BullMQ retry, same job data
      const retry = await processRankRun(job, deps());
      return { keyword, job, retry };
    }

    it('crash before the Serper call (lease left held): the retry takes over and completes', async () => {
      const { retry } = await crashThenRetry({
        keywords: dying({
          renewLease: async () => {
            throw new Crash();
          },
        }),
      });
      expect(retry).toMatchObject({ status: 'completed', fromCache: false });
      expect(serper.search).toHaveBeenCalledTimes(1);
      expect(await rows().countDocuments()).toBe(1);
    });

    it('crash after the Serper call (response cached): the retry completes from the cache', async () => {
      let renewals = 0;
      const { retry } = await crashThenRetry({
        keywords: dying({
          renewLease: async (lease, at) => {
            if (++renewals === 2) throw new Crash(); // the renewal right before the commit
            return keywords.renewLease(lease, at);
          },
        }),
      });
      expect(retry).toMatchObject({ status: 'completed', fromCache: true });
      expect(serper.search).toHaveBeenCalledTimes(1);
      expect(await rows().countDocuments()).toBe(1);
    });

    it('crash during the commit (transaction never committed): the retry completes', async () => {
      const { retry } = await crashThenRetry({
        keywords: dying(),
        commit: {
          commitRun: async () => {
            throw new Crash();
          },
        },
      });
      expect(retry).toMatchObject({ status: 'completed', fromCache: true });
      expect(serper.search).toHaveBeenCalledTimes(1);
      expect(await rows().countDocuments()).toBe(1);
    });

    it('crash right after the commit (job never acknowledged): the retry finds nothing to do', async () => {
      const { keyword, job, retry } = await crashThenRetry({
        keywords: dying(),
        commit: {
          commitRun: async (lease, input) => {
            await committer.commitRun(lease, input);
            throw new Crash();
          },
        },
      });
      expect(retry).toEqual({ status: 'skipped', reason: 'not_acquired' });
      expect(serper.search).toHaveBeenCalledTimes(1);
      expect(await rows().countDocuments()).toBe(1);
      expect((await keywordDoc(keyword._id))?.lastRunId).toBe(job.runId);
    });
  });

  describe.skipIf(!TEST_REDIS_URL)('with the real Redis SERP store (TEST_REDIS_URL)', () => {
    it('two processors on the same run at once → 1 Serper call and 1 row', async () => {
      const url = TEST_REDIS_URL as string;
      assertLocalRedisUrl(url);
      const redis = createRedis(url);
      await connectRedis(redis);
      const prefix = `seo-test:${randomUUID()}:`;
      try {
        const serp = createSerpStore(redis, {
          intervalHours: 6,
          dailyCap: 50,
          keyPrefix: prefix,
          now,
          lockPollMs: 20,
        });
        const keyword = await newKeyword();
        const job = jobFor(keyword);
        serper.search.mockImplementation(async () => {
          await new Promise((resolve) => setTimeout(resolve, 100));
          return SERP;
        });

        const outcomes = await Promise.all([
          processRankRun(job, deps({ serp })),
          processRankRun(job, deps({ serp })),
        ]);
        expect(outcomes.filter((o) => o.status === 'completed')).toHaveLength(1);
        expect(serper.search).toHaveBeenCalledTimes(1);
        expect(await rows().countDocuments()).toBe(1);
      } finally {
        const keys = await redis.keys(`${prefix}*`);
        if (keys.length > 0) await redis.del(...keys);
        await closeRedis(redis);
      }
    });
  });
});
