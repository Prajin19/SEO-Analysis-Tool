import { ObjectId } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ensureRankIndexes,
  KEYWORDS_COLLECTION,
  RANKINGS_COLLECTION,
  SCANS_COLLECTION,
} from '../../src/db/mongo.js';
import { createKeywordRepository } from '../../src/models/keywordRepository.js';
import { createRankingRepository } from '../../src/models/rankingRepository.js';
import { createScanRepository, type Owner } from '../../src/models/scanRepository.js';
import { createChangesService } from '../../src/services/changesService.js';
import {
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryMongo,
  type MemoryMongo,
} from '../helpers/memoryMongo.js';
import { perfectResult } from '../helpers/scanResult.js';

const PAGE = 'https://example.com/shoes';
const START = Date.UTC(2026, 0, 20, 1);
/** Day 0 is the last scan before the edit, day 1 the first one with it. */
const at = (day: number, hour = 0) => new Date(START + day * 86_400_000 + hour * 3_600_000);

describe('changesService (in-memory MongoDB)', () => {
  let mongo: MemoryMongo;
  const alice: Owner = { userId: new ObjectId() };
  const bob: Owner = { userId: new ObjectId() };

  beforeAll(async () => {
    mongo = await startMemoryMongo();
    await ensureRankIndexes(mongo.db);
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);
  afterAll(async () => {
    await mongo?.stop();
  });
  beforeEach(async () => {
    for (const name of [KEYWORDS_COLLECTION, RANKINGS_COLLECTION, SCANS_COLLECTION]) {
      await mongo.db.collection(name).deleteMany({});
    }
  });

  const service = (now = at(30), updates: { name: string; start: string; end: string }[] = []) =>
    createChangesService({
      keywords: createKeywordRepository(mongo.db),
      rankings: createRankingRepository(mongo.db),
      scans: createScanRepository(mongo.db),
      now: () => now,
      updates,
      updatesCheckedOn: now.toISOString().slice(0, 10),
    });

  async function keyword(owner: Owner, term: string, pageUrl: string | null = null) {
    const repo = createKeywordRepository(mongo.db);
    const { _id } = await repo.create(owner, { term, targetDomain: 'example.com', country: 'us' });
    await repo.setPage(owner, _id, pageUrl);
    return _id;
  }
  /** One check a day at `position(day)`. */
  const rank = (owner: Owner, keywordId: ObjectId, position: (day: number) => number | null) =>
    mongo.db.collection(RANKINGS_COLLECTION).insertMany(
      Array.from({ length: 45 }, (_, i) => i - 15).map((day) => ({
        runId: `rank:${keywordId.toHexString()}:${day}`,
        keywordId,
        userId: owner.userId,
        slotStart: at(day),
        checkedAt: at(day, 1),
        position: position(day),
        url: null,
      })),
    );
  const scan = (owner: Owner, day: number, title: string, overrides: object = {}) => {
    const result = perfectResult();
    result.title.text = title;
    return mongo.db.collection(SCANS_COLLECTION).insertOne({
      userId: owner.userId,
      url: PAGE,
      scanStatus: 'completed',
      result,
      completedAt: at(day),
      ...overrides,
    });
  };
  const movedUp = (day: number) => (day <= 0 ? 8 : 4);

  it('judges a change by the keyword’s own positions', async () => {
    const id = await keyword(alice, 'shoes', PAGE);
    await rank(alice, id, movedUp);
    for (let day = -5; day <= 5; day++) await scan(alice, day, day <= 0 ? 'Old' : 'New');

    const found = await service().listChanges(alice, id);
    expect(found).toMatchObject({ pageUrl: PAGE, firstScanAt: at(-5), lastScanAt: at(5) });
    expect(found.items).toHaveLength(1);
    expect(found.items[0]).toMatchObject({
      since: at(0).toISOString(),
      seenAt: at(1).toISOString(),
      changes: [{ field: 'title', from: 'Old', to: 'New' }],
      verdict: { kind: 'improved', before: 8, after: 4, final: true },
    });
  });

  it('lists the newest change first, and judges each knowing the others', async () => {
    const id = await keyword(alice, 'shoes', PAGE);
    await rank(alice, id, movedUp);
    await scan(alice, 0, 'A');
    await scan(alice, 1, 'B');
    await scan(alice, 3, 'C');
    const { items } = await service().listChanges(alice, id);
    expect(items.map((item) => item.changes[0]?.to)).toEqual(['C', 'B']);
    expect(items.map((item) => item.verdict)).toEqual([
      { kind: 'cant-tell', reason: 'other-change' },
      { kind: 'cant-tell', reason: 'other-change' },
    ]);
  });

  it('takes Google updates into account', async () => {
    const id = await keyword(alice, 'shoes', PAGE);
    await rank(alice, id, movedUp);
    await scan(alice, 0, 'A');
    await scan(alice, 1, 'B');
    const update = { name: 'Test update', start: '2026-01-21', end: '2026-01-22' };
    const { items } = await service(at(30), [update]).listChanges(alice, id);
    expect(items[0]?.verdict).toEqual({ kind: 'cant-tell', reason: 'google-update' });
  });

  it('ignores other pages, failed scans, and other people’s scans of the same page', async () => {
    const id = await keyword(alice, 'shoes', PAGE);
    await scan(alice, 0, 'A');
    await scan(alice, 1, 'Other page', { url: 'https://example.com/' });
    await scan(alice, 1, 'Failed', { scanStatus: 'failed', result: null });
    await scan(bob, 1, 'Not hers');
    await scan(alice, 2, 'A');
    expect((await service().listChanges(alice, id)).items).toEqual([]);
  });

  it('leaves out changes seen more than 90 days ago, but still judges by them', async () => {
    const id = await keyword(alice, 'shoes', PAGE);
    await rank(alice, id, movedUp);
    await scan(alice, -2, 'A');
    await scan(alice, -1, 'B'); // 91.5 days before `now`, and still settling at the edit below
    await scan(alice, 0, 'B');
    await scan(alice, 1, 'C');
    const { items } = await service(at(90, 12)).listChanges(alice, id);
    expect(items.map((item) => item.changes[0]?.to)).toEqual(['C']);
    expect(items[0]?.verdict).toEqual({ kind: 'cant-tell', reason: 'other-change' });
  });

  describe('the user’s other keywords, as context', () => {
    it('shows how they moved over the same days', async () => {
      const id = await keyword(alice, 'shoes', PAGE);
      const boots = await keyword(alice, 'boots');
      const samePage = await keyword(alice, 'trainers', PAGE);
      const notHers = await keyword(bob, 'sandals');
      await rank(alice, id, movedUp);
      await rank(alice, boots, () => 6);
      await rank(alice, samePage, movedUp); // moved by the same edit, so no comparison
      await rank(bob, notHers, () => 2);
      await scan(alice, 0, 'A');
      await scan(alice, 1, 'B');
      const { items } = await service().listChanges(alice, id);
      expect(items[0]?.otherKeywords).toEqual([{ term: 'boots', before: 6, after: 6 }]);
    });

    it('leaves them out without enough checks, or without a comparison to add to', async () => {
      const id = await keyword(alice, 'shoes', PAGE);
      await keyword(alice, 'boots'); // never checked
      const hats = await keyword(alice, 'hats');
      await rank(alice, id, movedUp);
      await scan(alice, 0, 'A');
      await scan(alice, 1, 'B');
      expect((await service().listChanges(alice, id)).items[0]?.otherKeywords).toEqual([]);

      await rank(alice, hats, () => 6);
      await mongo.db.collection(RANKINGS_COLLECTION).deleteMany({ checkedAt: { $gt: at(6) } });
      const measuring = await service(at(6)).listChanges(alice, id);
      expect(measuring.items[0]).toMatchObject({
        verdict: { kind: 'measuring' },
        otherKeywords: [],
      });
    });
  });

  it('answers NOT_FOUND for another user’s keyword', async () => {
    const id = await keyword(alice, 'shoes', PAGE);
    await expect(service().listChanges(bob, id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
