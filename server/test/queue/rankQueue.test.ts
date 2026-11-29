import { randomUUID } from 'node:crypto';
import { Backoffs, type Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { ObjectId } from 'mongodb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureRankIndexes, KEYWORDS_COLLECTION } from '../../src/db/mongo.js';
import {
  createKeywordRepository,
  type KeywordRepository,
} from '../../src/models/keywordRepository.js';
import {
  completedRetentionSeconds,
  createRankQueue,
  enqueueDue,
  enqueueKeyword,
  RANK_JOB,
  rankJobOptions,
  TICK_JOB,
  TICK_SCHEDULER_ID,
  tickPattern,
  upsertTickScheduler,
} from '../../src/queue/rankQueue.js';
import { closeRedis, connectRedis, createRedis } from '../../src/queue/redis.js';
import { rankRunIds } from '../../src/rank/slots.js';
import {
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryMongo,
  type MemoryMongo,
} from '../helpers/memoryMongo.js';
import { assertLocalRedisUrl, TEST_REDIS_URL } from '../helpers/redis.js';

describe('rank queue settings (no Redis needed)', () => {
  it('3 attempts, waiting 30 s then 60 s (as BullMQ itself computes them)', async () => {
    const opts = rankJobOptions(6);
    expect(opts.attempts).toBe(3);
    expect(opts.backoff).toEqual({ type: 'exponential', delay: 30_000 });
    const delay = (attemptsMade: number) =>
      Backoffs.calculate(opts.backoff as never, attemptsMade, new Error(), {} as never, undefined);
    expect(await delay(1)).toBe(30_000);
    expect(await delay(2)).toBe(60_000);
  });

  it('keeps completed jobs for 2 × the interval (dedupe for the slot), failed ones for 7 days', () => {
    expect(rankJobOptions(6)).toMatchObject({
      removeOnComplete: { age: 12 * 60 * 60 },
      removeOnFail: { age: 7 * 24 * 60 * 60 },
    });
    expect(completedRetentionSeconds(24)).toBe(48 * 60 * 60);
    expect(() => completedRetentionSeconds(5)).toThrow(RangeError);
  });

  it.each([
    [6, '5 */6 * * *'],
    [8, '5 */8 * * *'],
    [12, '5 */12 * * *'],
    [24, '5 */24 * * *'],
  ])('ticks 5 minutes after every %i-hour slot boundary: %s', (hours, pattern) => {
    expect(tickPattern(hours)).toBe(pattern);
  });

  it('rejects an interval that is not allowed', () => {
    expect(() => tickPattern(7)).toThrow(RangeError);
  });
});

describe.skipIf(!TEST_REDIS_URL)('rank queue against a real local Redis (TEST_REDIS_URL)', () => {
  const alice = { userId: new ObjectId() };
  const NOW = new Date('2026-11-29T06:07:00.000Z');
  const SLOT_06 = new Date('2026-11-29T06:00:00.000Z');
  let mongo: MemoryMongo;
  let keywords: KeywordRepository;
  let redis: Redis;
  let queue: Queue;

  beforeAll(async () => {
    assertLocalRedisUrl(TEST_REDIS_URL as string);
    mongo = await startMemoryMongo();
    await ensureRankIndexes(mongo.db);
    keywords = createKeywordRepository(mongo.db, { now: () => new Date('2026-11-29T05:00:00Z') });
    redis = createRedis(TEST_REDIS_URL as string);
    await connectRedis(redis);
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

  afterAll(async () => {
    if (redis) await closeRedis(redis);
    await mongo?.stop();
  });

  beforeEach(async () => {
    await mongo.db.collection(KEYWORDS_COLLECTION).deleteMany({});
    queue = createRankQueue(redis, `seo-test-${randomUUID()}`); // a fresh queue per test
  });

  afterEach(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
  });

  const create = (term: string) =>
    keywords.create(alice, { term, targetDomain: 'example.com', country: 'us' });

  it('adds one job per due keyword, with the deterministic jobId and the runId set once', async () => {
    const a = await create('a');
    const b = await create('b');
    const notDue = await create('c');
    await mongo.db
      .collection(KEYWORDS_COLLECTION)
      .updateOne({ _id: notDue._id }, { $set: { nextCheckAt: new Date('2026-11-29T12:00:00Z') } });

    expect(await enqueueDue({ queue, keywords, intervalHours: 6, now: NOW })).toBe(2);

    const jobs = await queue.getJobs(['waiting']);
    expect(jobs.map((job) => job.id).sort()).toEqual(
      [a, b].map((k) => rankRunIds(k._id.toHexString(), SLOT_06, 6).jobId).sort(),
    );
    for (const job of jobs) {
      const keywordId = (job.data as { keywordId: string }).keywordId;
      expect(job.name).toBe(RANK_JOB);
      expect(job.data).toEqual({
        keywordId,
        runId: rankRunIds(keywordId, SLOT_06, 6).runId,
        slotStart: '2026-11-29T06',
      });
      expect(job.id).not.toContain(':');
      expect(job.opts).toMatchObject({
        attempts: 3,
        backoff: { type: 'exponential', delay: 30_000 },
      });
    }
  });

  it('enqueuing the same slot twice gives one job per keyword', async () => {
    await create('a');
    await enqueueDue({ queue, keywords, intervalHours: 6, now: NOW });
    await enqueueDue({ queue, keywords, intervalHours: 6, now: new Date('2026-11-29T11:59:59Z') });
    expect(await queue.getJobCountByTypes('waiting')).toBe(1);
  });

  it('the next slot gets a new job; a long-overdue keyword gets only the current slot', async () => {
    const a = await create('a');
    await enqueueDue({ queue, keywords, intervalHours: 6, now: NOW });
    await enqueueDue({ queue, keywords, intervalHours: 6, now: new Date('2026-11-29T18:30:00Z') });

    const ids = (await queue.getJobs(['waiting'])).map((job) => job.id).sort();
    const hex = a._id.toHexString();
    expect(ids).toEqual([`rank-${hex}-2026-11-29T06`, `rank-${hex}-2026-11-29T18`]); // no 12:00
  });

  it('clears stale leases before enqueuing', async () => {
    const a = await create('a');
    const oldRun = rankRunIds(a._id.toHexString(), new Date('2026-11-29T00:00:00Z'), 6).runId;
    await keywords.acquireLease(a._id, oldRun, new Date('2026-11-29T05:00:00Z')); // > 15 min old
    await enqueueDue({ queue, keywords, intervalHours: 6, now: NOW });
    expect(
      (await mongo.db.collection(KEYWORDS_COLLECTION).findOne({ _id: a._id }))?.claimRunId,
    ).toBeNull();
  });

  it('enqueueKeyword adds exactly one job for the current slot, with the deterministic id', async () => {
    const a = await create('a');
    await enqueueKeyword({ queue, keywordId: a._id, intervalHours: 6, now: NOW });
    await enqueueKeyword({ queue, keywordId: a._id, intervalHours: 6, now: NOW }); // again

    const jobs = await queue.getJobs(['waiting']);
    expect(jobs).toHaveLength(1);
    const hex = a._id.toHexString();
    expect(jobs[0]?.id).toBe(rankRunIds(hex, SLOT_06, 6).jobId);
    expect(jobs[0]?.data).toEqual({
      keywordId: hex,
      runId: rankRunIds(hex, SLOT_06, 6).runId,
      slotStart: '2026-11-29T06',
    });
    expect(jobs[0]?.opts).toMatchObject({ attempts: 3 });
  });

  it('a tick after enqueueKeyword in the same slot adds no second job', async () => {
    const a = await create('a');
    await enqueueKeyword({ queue, keywordId: a._id, intervalHours: 6, now: NOW });
    await enqueueDue({ queue, keywords, intervalHours: 6, now: NOW });
    expect(await queue.getJobCountByTypes('waiting')).toBe(1);
  });

  it('nothing due: adds nothing', async () => {
    expect(await enqueueDue({ queue, keywords, intervalHours: 6, now: NOW })).toBe(0);
    expect(await queue.count()).toBe(0);
  });

  it('creates one persistent tick scheduler (UTC), and upserting again keeps one', async () => {
    await upsertTickScheduler(queue, 6);
    await upsertTickScheduler(queue, 6);
    const schedulers = await queue.getJobSchedulers();
    expect(schedulers).toHaveLength(1);
    expect(schedulers[0]).toMatchObject({
      key: TICK_SCHEDULER_ID,
      pattern: '5 */6 * * *',
      tz: 'UTC',
    });
    expect(await queue.getJobScheduler(TICK_SCHEDULER_ID)).toMatchObject({ name: TICK_JOB });
  });

  it('upserting with another interval replaces the schedule', async () => {
    await upsertTickScheduler(queue, 6);
    await upsertTickScheduler(queue, 12);
    const schedulers = await queue.getJobSchedulers();
    expect(schedulers).toHaveLength(1);
    expect(schedulers[0]?.pattern).toBe('5 */12 * * *');
  });
});
