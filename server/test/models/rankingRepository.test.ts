import { ObjectId } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureRankIndexes, RANKINGS_COLLECTION } from '../../src/db/mongo.js';
import {
  createRankingRepository,
  RANKING_LIST_MAX,
  type NewSnapshot,
  type RankingRepository,
} from '../../src/models/rankingRepository.js';
import { rankRunIds } from '../../src/rank/slots.js';
import {
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryMongo,
  type MemoryMongo,
} from '../helpers/memoryMongo.js';

const CREATED = new Date('2026-11-29T06:05:00.000Z');
const HOUR = 60 * 60 * 1000;
const alice = { userId: new ObjectId() };
const bob = { userId: new ObjectId() };

/** A snapshot of `keywordId` for the 6-hour slot starting `slotsAgo` slots before 06:00. */
function snapshot(
  keywordId: ObjectId,
  userId: ObjectId,
  slotsAgo = 0,
  overrides: Partial<NewSnapshot> = {},
): NewSnapshot {
  const slotStart = new Date(Date.parse('2026-11-29T06:00:00.000Z') - slotsAgo * 6 * HOUR);
  return {
    runId: rankRunIds(keywordId.toHexString(), slotStart, 6).runId,
    keywordId,
    userId,
    slotStart,
    checkedAt: new Date(slotStart.getTime() + 10 * 60 * 1000),
    position: 3,
    url: 'https://example.com/shoes',
    pagesAbove: [{ position: 1, url: 'https://competitor.com/' }],
    ...overrides,
  };
}

describe('rankingRepository (in-memory MongoDB)', () => {
  let mongo: MemoryMongo;
  let repo: RankingRepository;
  const raw = () => mongo.db.collection(RANKINGS_COLLECTION);

  beforeAll(async () => {
    mongo = await startMemoryMongo();
    await ensureRankIndexes(mongo.db);
    repo = createRankingRepository(mongo.db, { now: () => CREATED });
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

  afterAll(() => mongo?.stop());

  beforeEach(async () => {
    await raw().deleteMany({});
  });

  describe('insertSnapshot', () => {
    it('stores exactly the snapshot plus an id and createdAt', async () => {
      const input = snapshot(new ObjectId(), alice.userId);
      const stored = await repo.insertSnapshot(input);

      expect(await raw().findOne({ _id: stored._id })).toEqual({
        _id: stored._id,
        ...input,
        createdAt: CREATED,
      });
    });

    it('a second insert of the same run fails with RUN_ALREADY_STORED and changes nothing', async () => {
      const keywordId = new ObjectId();
      const first = await repo.insertSnapshot(
        snapshot(keywordId, alice.userId, 0, { position: 3 }),
      );
      await expect(
        repo.insertSnapshot(
          snapshot(keywordId, alice.userId, 0, { position: 7, url: 'https://example.com/other' }),
        ),
      ).rejects.toMatchObject({ code: 'RUN_ALREADY_STORED' });

      expect(await raw().find().toArray()).toEqual([first]);
    });

    it('of 10 simultaneous inserts of the same run, exactly one row is stored', async () => {
      const input = snapshot(new ObjectId(), alice.userId);
      const results = await Promise.allSettled(
        Array.from({ length: 10 }, () => repo.insertSnapshot(input)),
      );

      expect(await raw().countDocuments({ runId: input.runId })).toBe(1);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const r of results.filter((r) => r.status === 'rejected')) {
        expect(r.reason).toMatchObject({ code: 'RUN_ALREADY_STORED' });
      }
    });

    it('stores one row per slot for the same keyword', async () => {
      const keywordId = new ObjectId();
      for (const slotsAgo of [0, 1, 2])
        await repo.insertSnapshot(snapshot(keywordId, alice.userId, slotsAgo));
      expect(await raw().countDocuments({ keywordId })).toBe(3);
    });

    it('a null position and url (not in the top results) are stored as null', async () => {
      const stored = await repo.insertSnapshot(
        snapshot(new ObjectId(), alice.userId, 0, { position: null, url: null }),
      );
      expect(await repo.findByRunId(stored.runId)).toMatchObject({ position: null, url: null });
    });
  });

  describe('findByRunId', () => {
    it('finds a stored run, and returns null for an unknown one', async () => {
      const stored = await repo.insertSnapshot(snapshot(new ObjectId(), alice.userId));
      expect(await repo.findByRunId(stored.runId)).toEqual(stored);
      expect(await repo.findByRunId('rank:665f1c2e9b1d4a0012345678:2026-11-29T00')).toBeNull();
    });
  });

  describe('listForKeyword', () => {
    it('leaves out the pages above, which history doesn’t show', async () => {
      const keywordId = new ObjectId();
      await repo.insertSnapshot(snapshot(keywordId, alice.userId));
      const [row] = await repo.listForKeyword(alice, keywordId);
      expect(row).toMatchObject({ position: 3 });
      expect(row).not.toHaveProperty('pagesAbove');
    });

    it("returns the owner's snapshots for the keyword, newest first", async () => {
      const keywordId = new ObjectId();
      for (const slotsAgo of [2, 0, 1])
        await repo.insertSnapshot(snapshot(keywordId, alice.userId, slotsAgo));
      await repo.insertSnapshot(snapshot(new ObjectId(), alice.userId)); // another keyword

      const list = await repo.listForKeyword(alice, keywordId);
      expect(list.map((s) => s.checkedAt.toISOString())).toEqual([
        '2026-11-29T06:10:00.000Z',
        '2026-11-29T00:10:00.000Z',
        '2026-11-28T18:10:00.000Z',
      ]);
    });

    it("never returns another user's snapshots", async () => {
      const keywordId = new ObjectId();
      await repo.insertSnapshot(snapshot(keywordId, bob.userId));
      expect(await repo.listForKeyword(alice, keywordId)).toEqual([]);
    });

    it('filters by an inclusive from/to range on checkedAt and applies the limit', async () => {
      const keywordId = new ObjectId();
      for (const slotsAgo of [0, 1, 2, 3])
        await repo.insertSnapshot(snapshot(keywordId, alice.userId, slotsAgo));

      const ranged = await repo.listForKeyword(alice, keywordId, {
        from: new Date('2026-11-28T18:10:00.000Z'),
        to: new Date('2026-11-29T00:10:00.000Z'),
      });
      expect(ranged.map((s) => s.checkedAt.toISOString())).toEqual([
        '2026-11-29T00:10:00.000Z',
        '2026-11-28T18:10:00.000Z',
      ]);
      expect(await repo.listForKeyword(alice, keywordId, { limit: 2 })).toHaveLength(2);
    });

    it.each([0, -1, 1.5, RANKING_LIST_MAX + 1])('rejects limit %s', (limit) => {
      expect(() => repo.listForKeyword(alice, new ObjectId(), { limit })).toThrow(RangeError);
    });
  });
});
