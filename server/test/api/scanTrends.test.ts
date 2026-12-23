import { SCAN_TRENDS_MAX, ScanTrendsResponseSchema, type ScanResult } from '@seo/shared';
import type { Express } from 'express';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { SCANS_COLLECTION } from '../../src/db/mongo.js';
import type { SafeHttpClient } from '../../src/net/safeHttp.js';
import {
  createTestUser,
  NO_RATE_LIMITS,
  TEST_ORIGIN,
  TEST_SESSION,
  type TestUser,
} from '../helpers/auth.js';
import {
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryMongo,
  type MemoryMongo,
} from '../helpers/memoryMongo.js';
import { perfectResult, resultWithIssues } from '../helpers/scanResult.js';

describe('GET /api/scans/trends (in-memory MongoDB)', () => {
  let mongo: MemoryMongo;
  let app: Express;
  let alice: TestUser;
  let bob: TestUser;

  beforeAll(async () => {
    mongo = await startMemoryMongo();
    app = createApp({
      enqueueRankCheck: null,
      db: mongo.db,
      http: {} as SafeHttpClient, // nothing here scans
      session: TEST_SESSION,
      allowedOrigins: [TEST_ORIGIN],
      rateLimits: NO_RATE_LIMITS,
    });
    [alice, bob] = [await createTestUser(mongo.db), await createTestUser(mongo.db)];
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

  afterAll(() => mongo?.stop());
  beforeEach(async () => {
    await mongo.db.collection(SCANS_COLLECTION).deleteMany({});
  });

  const scan = (user: TestUser, day: string, result: ScanResult | null = perfectResult()) => {
    const at = new Date(`${day}T10:00:00Z`);
    return {
      _id: new ObjectId(),
      userId: user.owner.userId,
      url: 'https://example.com/',
      hostname: 'example.com',
      scanStatus: result ? 'completed' : 'failed',
      scanError: result ? null : { code: 'TIMEOUT', message: 'Timed out' },
      reportStatus: null,
      result,
      createdAt: at,
      startedAt: at,
      completedAt: at,
    };
  };
  const insert = (...docs: ReturnType<typeof scan>[]) =>
    mongo.db.collection(SCANS_COLLECTION).insertMany(docs);
  const trends = (query = '') =>
    request(app).get(`/api/scans/trends${query}`).set('Cookie', alice.cookie);

  it('returns only my completed scans, scored, newest first', async () => {
    await insert(
      scan(alice, '2026-12-01', resultWithIssues()),
      scan(alice, '2026-12-02', null),
      scan(bob, '2026-12-03'),
      scan(alice, '2026-12-04'),
    );
    const res = await trends();
    expect(res.status).toBe(200);
    const { items, truncated } = ScanTrendsResponseSchema.parse(res.body);
    expect(truncated).toBe(false);
    // A broken link fails Links (−15) and a missing alt text is a warning (−5).
    expect(items.map((i) => i.score)).toEqual([100, 80]);
    expect(items[1]).toMatchObject({
      hostname: 'example.com',
      completedAt: '2026-12-01T10:00:00.000Z',
      sections: { links: 'fail', images: 'warn', title: 'pass' },
      ttfbMs: 250,
      totalMs: 400,
      htmlBytes: 12_345,
    });
    expect(res.body.items[0]).not.toHaveProperty('result');
  });

  it('starts at `from`, inclusive', async () => {
    await insert(scan(alice, '2026-12-01'), scan(alice, '2026-12-05'));
    const count = async (from: string) =>
      (await trends(`?from=${encodeURIComponent(from)}`)).body.items.length;
    expect(await count('2026-12-05T10:00:00Z')).toBe(1);
    expect(await count('2026-12-05T10:00:00.001Z')).toBe(0);
    expect(await count('2026-12-01T00:00:00+05:30')).toBe(2);
  });

  it('keeps the newest scans and says so when there are too many', async () => {
    const old = scan(alice, '2026-11-01', resultWithIssues());
    await insert(old, ...Array.from({ length: SCAN_TRENDS_MAX }, () => scan(alice, '2026-12-01')));
    const { items, truncated } = ScanTrendsResponseSchema.parse((await trends()).body);
    expect(items).toHaveLength(SCAN_TRENDS_MAX);
    expect(truncated).toBe(true);
    expect(items.some((i) => i.id === old._id.toHexString())).toBe(false);
  });

  it('rejects a date without a timezone, and visitors who are not logged in', async () => {
    expect((await trends('?from=2026-12-01')).status).toBe(400);
    expect((await request(app).get('/api/scans/trends')).status).toBe(401);
  });
});
