import { MongoError, ObjectId } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureRankIndexes, KEYWORDS_COLLECTION, RANKINGS_COLLECTION } from '../../src/db/mongo.js';
import {
  createKeywordRepository,
  LEASE_STALE_AFTER_MS,
  type KeywordDocument,
  type KeywordRepository,
} from '../../src/models/keywordRepository.js';
import {
  createRankingRepository,
  type RankingRepository,
} from '../../src/models/rankingRepository.js';
import {
  createRankRunCommitter,
  type CommitRunInput,
  type RankRunCommitter,
} from '../../src/models/rankRunCommit.js';
import { rankRunIds } from '../../src/rank/slots.js';
import {
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryReplSet,
  type MemoryMongo,
} from '../helpers/memoryMongo.js';

const SLOT_06 = new Date('2026-11-29T06:00:00.000Z');
const SLOT_12 = new Date('2026-11-29T12:00:00.000Z');
const T0 = new Date('2026-11-29T06:10:00.000Z');
const MINUTE = 60_000;
const at = (base: Date, ms: number) => new Date(base.getTime() + ms);
const alice = { userId: new ObjectId() };

describe('rankRunCommit (in-memory replica set, real transactions)', () => {
  let mongo: MemoryMongo;
  let keywords: KeywordRepository;
  let rankings: RankingRepository;
  let committer: RankRunCommitter;
  /** The committer's clock (lease validation), separate from each snapshot's checkedAt. */
  let clock: Date;
  const keywordDocs = () => mongo.db.collection<KeywordDocument>(KEYWORDS_COLLECTION);
  const rows = () => mongo.db.collection(RANKINGS_COLLECTION);

  beforeAll(async () => {
    mongo = await startMemoryReplSet();
    await ensureRankIndexes(mongo.db);
    keywords = createKeywordRepository(mongo.db, { now: () => T0 });
    rankings = createRankingRepository(mongo.db, { now: () => T0 });
    committer = createRankRunCommitter({
      client: mongo.client,
      keywords,
      rankings,
      now: () => clock,
    });
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

  afterAll(() => mongo?.stop());

  beforeEach(async () => {
    await keywordDocs().deleteMany({});
    await rows().deleteMany({});
    clock = T0;
  });

  async function setup() {
    const keyword = await keywords.create(alice, {
      term: 'running shoes',
      targetDomain: 'example.com',
      country: 'us',
    });
    const runId = rankRunIds(keyword._id.toHexString(), SLOT_06, 6).runId;
    return { keyword, runId };
  }

  const input = (checkedAt: Date, position: number | null = 4): CommitRunInput => ({
    userId: alice.userId,
    slotStart: SLOT_06,
    intervalHours: 6,
    checkedAt,
    position,
    url: position === null ? null : 'https://example.com/shoes',
    pagesAbove: [{ position: 1, url: 'https://competitor.com/' }],
  });

  it('stores the snapshot and completes the run together', async () => {
    const { keyword, runId } = await setup();
    const lease = (await keywords.acquireLease(keyword._id, runId, T0))!;

    expect(await committer.commitRun(lease, input(T0))).toBe('committed');
    expect(
      await rows()
        .find({}, { projection: { _id: 0, createdAt: 0 } })
        .toArray(),
    ).toEqual([
      {
        runId,
        keywordId: keyword._id,
        userId: alice.userId,
        slotStart: SLOT_06,
        checkedAt: T0,
        position: 4,
        url: 'https://example.com/shoes',
        pagesAbove: [{ position: 1, url: 'https://competitor.com/' }],
      },
    ]);
    expect(await keywordDocs().findOne({ _id: keyword._id })).toMatchObject({
      lastRunId: runId,
      lastPosition: 4,
      nextCheckAt: SLOT_12,
      claimToken: null,
    });
  });

  it('a superseded attempt stores nothing, even though no snapshot exists yet', async () => {
    const { keyword, runId } = await setup();
    const old = (await keywords.acquireLease(keyword._id, runId, T0))!;
    const current = (await keywords.acquireLease(keyword._id, runId, at(T0, MINUTE)))!; // a retry

    // The old attempt reaches the commit first: inserting first must not let it win.
    expect(await committer.commitRun(old, input(at(T0, 2 * MINUTE), 9))).toBe('lease_lost');
    expect(await rows().countDocuments()).toBe(0);
    expect(await keywordDocs().findOne({ _id: keyword._id })).toMatchObject({
      claimToken: current.token,
      lastRunId: null,
    });

    // The current holder then stores its own result.
    expect(await committer.commitRun(current, input(at(T0, 3 * MINUTE), 2))).toBe('committed');
    expect(await rows().find().toArray()).toEqual([
      expect.objectContaining({ runId, position: 2 }),
    ]);
  });

  it('a holder whose lease went stale cannot commit, even if nobody took it over', async () => {
    const { keyword, runId } = await setup();
    const lease = (await keywords.acquireLease(keyword._id, runId, T0))!;

    clock = at(T0, LEASE_STALE_AFTER_MS + 1);
    // checkedAt (the snapshot's time) is irrelevant: the committer's own clock decides.
    expect(await committer.commitRun(lease, input(T0))).toBe('lease_lost');
    expect(await rows().countDocuments()).toBe(0);
    expect((await keywordDocs().findOne({ _id: keyword._id }))?.lastRunId).toBeNull();
  });

  it('a holder whose lease was taken over by the next slot cannot commit the old slot', async () => {
    const { keyword, runId } = await setup();
    const old = (await keywords.acquireLease(keyword._id, runId, T0))!;
    const run12 = rankRunIds(keyword._id.toHexString(), SLOT_12, 6).runId;
    await keywords.acquireLease(keyword._id, run12, at(T0, 20 * MINUTE));

    expect(await committer.commitRun(old, input(at(T0, 20 * MINUTE)))).toBe('lease_lost');
    expect(await rows().countDocuments()).toBe(0);
  });

  it('rolls the keyword update back when the snapshot insert fails (run already stored)', async () => {
    const { keyword, runId } = await setup();
    const lease = (await keywords.acquireLease(keyword._id, runId, T0))!;
    // An inconsistent leftover row for this run (can't happen through the committer).
    await rows().insertOne({ runId, keywordId: keyword._id, position: 1 });
    const before = await keywordDocs().findOne({ _id: keyword._id });

    expect(await committer.commitRun(lease, input(T0))).toBe('already_stored');
    expect(await keywordDocs().findOne({ _id: keyword._id })).toEqual(before); // still leased
    expect(await rows().countDocuments()).toBe(1);
  });

  it('a lease taken over while commits race: exactly one of 5 attempts commits', async () => {
    const { keyword, runId } = await setup();
    const leases = [];
    for (let i = 0; i < 5; i++) {
      leases.push((await keywords.acquireLease(keyword._id, runId, at(T0, i * 1000)))!);
    }
    const outcomes = await Promise.all(
      leases.map((lease, i) => committer.commitRun(lease, input(at(T0, MINUTE), i + 1))),
    );

    expect(outcomes.filter((o) => o === 'committed')).toHaveLength(1);
    expect(outcomes.at(-1)).toBe('committed'); // only the latest token is valid
    expect(await rows().find().toArray()).toEqual([expect.objectContaining({ position: 5 })]);
  });

  it('committing the same lease twice stores one row (the second finds the lease gone)', async () => {
    const { keyword, runId } = await setup();
    const lease = (await keywords.acquireLease(keyword._id, runId, T0))!;
    const outcomes = await Promise.all([
      committer.commitRun(lease, input(T0)),
      committer.commitRun(lease, input(T0)),
    ]);
    expect(outcomes.sort()).toEqual(['committed', 'lease_lost']);
    expect(await rows().countDocuments()).toBe(1);
  });

  describe('transaction retries', () => {
    /** The error MongoDB raises for a write conflict; the driver retries the transaction. */
    const transientError = () => {
      const err = new MongoError('WriteConflict (simulated)');
      err.addErrorLabel('TransientTransactionError');
      return err;
    };

    /**
     * A committer whose first transaction attempt does its real update, then hits a write
     * conflict (so the driver rolls it back and runs the callback again). `beforeRetry`
     * runs between the attempts.
     */
    function committerWithOneConflict(beforeRetry: () => void) {
      let attempts = 0;
      const conflicting: KeywordRepository = {
        ...keywords,
        async completeRun(...args) {
          const completed = await keywords.completeRun(...args);
          if (++attempts === 1) {
            beforeRetry();
            throw transientError();
          }
          return completed;
        },
      };
      const retrying = createRankRunCommitter({
        client: mongo.client,
        keywords: conflicting,
        rankings,
        now: () => clock,
      });
      return { retrying, attempts: () => attempts };
    }

    it('a retried attempt after the lease expired (nobody took over) stores nothing', async () => {
      const { keyword, runId } = await setup();
      const lease = (await keywords.acquireLease(keyword._id, runId, T0))!;
      clock = at(T0, 14 * MINUTE); // the first attempt: the lease is still live
      const { retrying, attempts } = committerWithOneConflict(() => {
        clock = at(T0, LEASE_STALE_AFTER_MS + 1); // the retry runs after the lease expired
      });

      expect(await retrying.commitRun(lease, input(at(T0, 14 * MINUTE)))).toBe('lease_lost');
      expect(attempts()).toBe(2); // the driver really did run the callback again
      expect(await rows().countDocuments()).toBe(0);
      // The first attempt's update was rolled back: the keyword is still leased, not completed.
      expect(await keywordDocs().findOne({ _id: keyword._id })).toMatchObject({
        claimToken: lease.token,
        claimedAt: T0,
        lastRunId: null,
      });
    });

    it('a retried attempt while the lease is still live commits, keeping the original checkedAt', async () => {
      const { keyword, runId } = await setup();
      const lease = (await keywords.acquireLease(keyword._id, runId, T0))!;
      clock = at(T0, 5 * MINUTE);
      const { retrying, attempts } = committerWithOneConflict(() => {
        clock = at(T0, 6 * MINUTE);
      });

      expect(await retrying.commitRun(lease, input(at(T0, 5 * MINUTE)))).toBe('committed');
      expect(attempts()).toBe(2);
      expect(await rows().find().toArray()).toEqual([
        expect.objectContaining({ runId, checkedAt: at(T0, 5 * MINUTE) }),
      ]);
      expect((await keywordDocs().findOne({ _id: keyword._id }))?.lastCheckedAt).toEqual(
        at(T0, 5 * MINUTE),
      );
    });
  });
});
