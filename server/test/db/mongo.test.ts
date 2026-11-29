import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  connectMongo,
  ensureRankIndexes,
  ensureScanIndexes,
  KEYWORD_INDEXES,
  KEYWORDS_COLLECTION,
  RANKING_INDEXES,
  RANKINGS_COLLECTION,
  SCAN_INDEXES,
  SCANS_COLLECTION,
} from '../../src/db/mongo.js';
import {
  assertLocalUri,
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryMongo,
  type MemoryMongo,
} from '../helpers/memoryMongo.js';

describe('db/mongo (in-memory MongoDB)', () => {
  let mongo: MemoryMongo;

  beforeAll(async () => {
    mongo = await startMemoryMongo();
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

  afterAll(() => mongo?.stop());

  it('connects, pings and closes', async () => {
    const connection = await connectMongo(mongo.uri, 'connect_test');
    expect(connection.db.databaseName).toBe('connect_test');
    expect(await connection.db.command({ ping: 1 })).toMatchObject({ ok: 1 });
    await connection.close();
  });

  it('fails fast when the server is unreachable', async () => {
    await expect(
      connectMongo('mongodb://127.0.0.1:1/', 'nowhere', { serverSelectionTimeoutMS: 300 }),
    ).rejects.toThrow();
  });

  it('creates the scan indexes, and running it again changes nothing (idempotent)', async () => {
    await ensureScanIndexes(mongo.db);
    const first = await mongo.db.collection(SCANS_COLLECTION).indexes();
    await ensureScanIndexes(mongo.db);
    const second = await mongo.db.collection(SCANS_COLLECTION).indexes();

    expect(second).toEqual(first);
    const byName = new Map(second.map((index) => [index.name, index.key]));
    for (const spec of SCAN_INDEXES) expect(byName.get(spec.name)).toEqual(spec.key);
  });

  it('surfaces a conflicting index definition instead of silently replacing it', async () => {
    const db = mongo.client.db('conflict_test');
    await db.collection(SCANS_COLLECTION).createIndex({ hostname: 1 }, { name: 'userId_1__id_-1' });
    await expect(ensureScanIndexes(db)).rejects.toThrow();
  });

  it('creates the keyword and ranking indexes, idempotently', async () => {
    const db = mongo.client.db('rank_index_test');
    await ensureRankIndexes(db);
    const first = await Promise.all(
      [KEYWORDS_COLLECTION, RANKINGS_COLLECTION].map((name) => db.collection(name).indexes()),
    );
    await ensureRankIndexes(db);
    const second = await Promise.all(
      [KEYWORDS_COLLECTION, RANKINGS_COLLECTION].map((name) => db.collection(name).indexes()),
    );
    expect(second).toEqual(first);

    const [keywordIndexes, rankingIndexes] = second;
    for (const [specs, actual] of [
      [KEYWORD_INDEXES, keywordIndexes],
      [RANKING_INDEXES, rankingIndexes],
    ] as const) {
      for (const spec of specs) {
        expect(actual?.find((index) => index.name === spec.name)).toMatchObject({
          key: spec.key,
          ...(spec.unique ? { unique: true } : {}),
        });
      }
    }
  });

  it('keeps the ranking index names db:setup has always used, so existing databases match', () => {
    expect(RANKING_INDEXES).toEqual([
      { name: 'runId_1', key: { runId: 1 }, unique: true },
      { name: 'keywordId_1_checkedAt_-1', key: { keywordId: 1, checkedAt: -1 } },
    ]);
  });
});

describe('test isolation from Atlas', () => {
  it.each([
    'mongodb+srv://user:pass@cluster0.example.mongodb.net/',
    'mongodb://db.example.com:27017/',
    'mongodb://10.0.0.5:27017/',
  ])('refuses a non-local URI: %s', (uri) => {
    expect(() => assertLocalUri(uri)).toThrow(/non-local/);
  });

  it('accepts a loopback URI', () => {
    expect(() => assertLocalUri('mongodb://127.0.0.1:51234/')).not.toThrow();
  });
});
