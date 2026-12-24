import {
  ApiErrorSchema,
  ChangeListResponseSchema,
  KeywordListResponseSchema,
  KeywordSchema,
  MAX_KEYWORD_TERM_LENGTH,
  RankingListResponseSchema,
} from '@seo/shared';
import type { Express } from 'express';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, type AppDeps } from '../../src/app.js';
import {
  ensureRankIndexes,
  KEYWORDS_COLLECTION,
  RANKINGS_COLLECTION,
  SCANS_COLLECTION,
} from '../../src/db/mongo.js';
import { createSafeHttp } from '../../src/net/safeHttp.js';
import type { EnqueuePageScan, EnqueueRankCheck } from '../../src/services/keywordService.js';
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
import { perfectResult } from '../helpers/scanResult.js';

const KEYWORD = { term: 'best running shoes', targetDomain: 'example.com', country: 'gb' };
/** The only fields a keyword response may have (no lease, owner, slot or lastRunId). */
const PUBLIC_KEYWORD_FIELDS = [
  'active',
  'country',
  'createdAt',
  'id',
  'lastCheckedAt',
  'lastPosition',
  'nextCheckAt',
  'pageUrl',
  'targetDomain',
  'term',
];

describe('/api/keywords (in-memory MongoDB)', () => {
  let mongo: MemoryMongo;
  let alice: TestUser;
  let bob: TestUser;
  const logError = vi.fn();
  const enqueueRankCheck = vi.fn<EnqueueRankCheck>(async () => {});
  const enqueuePageScan = vi.fn<EnqueuePageScan>(async () => {});
  const unusedHttp = createSafeHttp(); // keyword routes make no outbound requests

  const appWith = (overrides: Partial<AppDeps> = {}): Express =>
    createApp({
      db: mongo.db,
      http: unusedHttp,
      session: TEST_SESSION,
      allowedOrigins: [TEST_ORIGIN],
      rateLimits: NO_RATE_LIMITS,
      logError,
      enqueueRankCheck,
      enqueuePageScan,
      ...overrides,
    });
  let app: Express;

  const as = (user: TestUser, target: Express = app) => {
    const agent = request(target);
    return {
      get: (path: string) => agent.get(path).set('Cookie', user.cookie),
      post: (path: string) =>
        agent.post(path).set('Cookie', user.cookie).set('Origin', TEST_ORIGIN),
      put: (path: string) => agent.put(path).set('Cookie', user.cookie).set('Origin', TEST_ORIGIN),
      delete: (path: string) =>
        agent.delete(path).set('Cookie', user.cookie).set('Origin', TEST_ORIGIN),
    };
  };
  const expectError = (res: request.Response, status: number, code: string) => {
    expect(res.status).toBe(status);
    const parsed = ApiErrorSchema.parse(res.body); // always the shared error shape
    expect(parsed.error.code).toBe(code);
    return parsed.error;
  };
  const create = async (user: TestUser, body: object = KEYWORD) => {
    const res = await as(user).post('/api/keywords').send(body);
    expect(res.status).toBe(201);
    return KeywordSchema.parse(res.body);
  };

  beforeAll(async () => {
    mongo = await startMemoryMongo();
    await ensureRankIndexes(mongo.db);
    app = appWith();
    alice = await createTestUser(mongo.db);
    bob = await createTestUser(mongo.db);
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

  afterAll(async () => {
    await unusedHttp.close();
    await mongo?.stop();
  });

  beforeEach(async () => {
    await mongo.db.collection(KEYWORDS_COLLECTION).deleteMany({});
    await mongo.db.collection(RANKINGS_COLLECTION).deleteMany({});
    logError.mockClear();
    enqueueRankCheck.mockReset();
    enqueueRankCheck.mockResolvedValue(undefined);
    enqueuePageScan.mockReset();
    enqueuePageScan.mockResolvedValue(undefined);
  });

  describe('authentication and CSRF', () => {
    const someId = new ObjectId().toHexString();

    it.each([
      ['POST', '/api/keywords'],
      ['GET', '/api/keywords'],
      ['DELETE', `/api/keywords/${someId}`],
      ['GET', `/api/keywords/${someId}/rankings`],
    ])('%s %s needs a session (401)', async (method, path) => {
      const agent = request(app);
      const req =
        method === 'POST'
          ? agent.post(path).set('Origin', TEST_ORIGIN).send(KEYWORD)
          : method === 'DELETE'
            ? agent.delete(path).set('Origin', TEST_ORIGIN)
            : agent.get(path);
      expectError(await req, 401, 'UNAUTHENTICATED');
    });

    it('refuses state-changing requests from another origin (403), before doing anything', async () => {
      const post = await request(app)
        .post('/api/keywords')
        .set('Cookie', alice.cookie)
        .set('Origin', 'https://evil.example')
        .send(KEYWORD);
      expectError(post, 403, 'CSRF_ORIGIN');

      const created = await create(alice);
      const del = await request(app)
        .delete(`/api/keywords/${created.id}`)
        .set('Cookie', alice.cookie)
        .set('Origin', 'https://evil.example');
      expectError(del, 403, 'CSRF_ORIGIN');
      expect(await mongo.db.collection(KEYWORDS_COLLECTION).countDocuments()).toBe(1);
    });

    it('accepts only JSON bodies (415)', async () => {
      const res = await as(alice)
        .post('/api/keywords')
        .set('Content-Type', 'text/plain')
        .send('term=shoes');
      expectError(res, 415, 'UNSUPPORTED_MEDIA_TYPE');
    });
  });

  describe('POST /api/keywords', () => {
    it('creates the keyword (201), returns only public fields, and enqueues its first check once', async () => {
      const keyword = await create(alice);

      expect(keyword).toMatchObject({
        term: 'best running shoes',
        targetDomain: 'example.com',
        country: 'gb',
        active: true,
        lastCheckedAt: null,
        lastPosition: null,
      });
      expect(keyword.nextCheckAt).toBe(keyword.createdAt); // due at once
      const res = await as(alice).get('/api/keywords');
      expect(Object.keys(res.body.items[0]).sort()).toEqual(PUBLIC_KEYWORD_FIELDS);
      expect(enqueueRankCheck).toHaveBeenCalledTimes(1);
      expect(enqueueRankCheck.mock.calls[0]?.[0].toHexString()).toBe(keyword.id);
    });

    it('normalizes the input and defaults the country to us', async () => {
      const keyword = await create(alice, {
        term: '  Best Running Shoes ',
        targetDomain: ' WWW.Example.COM. ',
      });
      expect(keyword).toMatchObject({
        term: 'Best Running Shoes',
        targetDomain: 'www.example.com',
        country: 'us',
      });

      expect((await create(alice, { ...KEYWORD, country: ' GB ' })).country).toBe('gb');
    });

    it.each([
      ['a missing term', { targetDomain: 'example.com' }, 'term'],
      ['an empty term', { ...KEYWORD, term: '   ' }, 'term'],
      ['a too-long term', { ...KEYWORD, term: 'x'.repeat(MAX_KEYWORD_TERM_LENGTH + 1) }, 'term'],
      ['a non-string term', { ...KEYWORD, term: 42 }, 'term'],
      ['a missing domain', { term: 'shoes' }, 'targetDomain'],
      [
        'a URL instead of a hostname',
        { ...KEYWORD, targetDomain: 'https://example.com' },
        'targetDomain',
      ],
      ['a hostname with a path', { ...KEYWORD, targetDomain: 'example.com/shoes' }, 'targetDomain'],
      ['a hostname with a port', { ...KEYWORD, targetDomain: 'example.com:8080' }, 'targetDomain'],
      ['a single-label hostname', { ...KEYWORD, targetDomain: 'localhost' }, 'targetDomain'],
      ['an invalid character', { ...KEYWORD, targetDomain: 'exa_mple.com' }, 'targetDomain'],
      [
        'a label starting with a hyphen',
        { ...KEYWORD, targetDomain: '-bad.example.com' },
        'targetDomain',
      ],
      ['a space in the hostname', { ...KEYWORD, targetDomain: 'exa mple.com' }, 'targetDomain'],
      ['an unassigned country code', { ...KEYWORD, country: 'zz' }, 'country'],
      ['the uk alias (ISO uses gb)', { ...KEYWORD, country: 'uk' }, 'country'],
      ['a three-letter country code', { ...KEYWORD, country: 'usa' }, 'country'],
      ['a non-string country', { ...KEYWORD, country: 1 }, 'country'],
    ])('rejects %s (400)', async (_label, body, field) => {
      const res = await as(alice).post('/api/keywords').send(body);
      const error = expectError(res, 400, 'VALIDATION_ERROR');
      expect(JSON.stringify(error.details)).toContain(field);
      expect(enqueueRankCheck).not.toHaveBeenCalled();
      expect(await mongo.db.collection(KEYWORDS_COLLECTION).countDocuments()).toBe(0);
    });

    it('rejects a duplicate (same term, domain and country; any case or spacing) with 409', async () => {
      await create(alice);
      const res = await as(alice)
        .post('/api/keywords')
        .send({ term: ' BEST  running Shoes', targetDomain: 'EXAMPLE.com', country: 'GB' });
      expectError(res, 409, 'KEYWORD_EXISTS');
      expect(enqueueRankCheck).toHaveBeenCalledTimes(1); // only for the first one
    });

    it('allows the same keyword for another user', async () => {
      await create(alice);
      await create(bob);
    });

    it('allows at most 3 keywords per user (422 KEYWORD_LIMIT)', async () => {
      for (const term of ['a', 'b', 'c']) await create(alice, { ...KEYWORD, term });
      const res = await as(alice)
        .post('/api/keywords')
        .send({ ...KEYWORD, term: 'd' });
      const error = expectError(res, 422, 'KEYWORD_LIMIT');
      expect(error.details).toEqual({ limit: 3 });
    });

    it('still returns 201 when enqueueing fails, and logs it (the next tick picks the keyword up)', async () => {
      enqueueRankCheck.mockRejectedValue(new Error('Redis is down'));
      const keyword = await create(alice);

      expect(logError).toHaveBeenCalledWith(
        'Could not enqueue the first rank check for a new keyword',
        expect.any(Error),
      );
      const stored = await mongo.db
        .collection(KEYWORDS_COLLECTION)
        .findOne({ _id: new ObjectId(keyword.id) });
      expect(stored?.nextCheckAt.getTime()).toBeLessThanOrEqual(Date.now()); // still due
    });

    it('works without rank tracking (enqueueRankCheck: null)', async () => {
      await create(alice, KEYWORD);
      const res = await as(alice, appWith({ enqueueRankCheck: null }))
        .post('/api/keywords')
        .send({ ...KEYWORD, term: 'other' });
      expect(res.status).toBe(201);
    });

    it('is rate-limited per user, with its own counter (429 + Retry-After)', async () => {
      const limited = appWith({ rateLimits: { ...NO_RATE_LIMITS, scanCreations: 2 } });
      for (const term of ['a', 'b']) {
        expect(
          (
            await as(alice, limited)
              .post('/api/keywords')
              .send({ ...KEYWORD, term })
          ).status,
        ).toBe(201);
      }
      const res = await as(alice, limited)
        .post('/api/keywords')
        .send({ ...KEYWORD, term: 'c' });
      expectError(res, 429, 'RATE_LIMITED');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      // Another user has their own allowance.
      expect((await as(bob, limited).post('/api/keywords').send(KEYWORD)).status).toBe(201);
    });
  });

  describe('GET /api/keywords', () => {
    it("lists only the user's own keywords, oldest first", async () => {
      const first = await create(alice, { ...KEYWORD, term: 'first' });
      await create(bob);
      const second = await create(alice, { ...KEYWORD, term: 'second' });

      const res = await as(alice).get('/api/keywords');
      expect(res.status).toBe(200);
      const { items } = KeywordListResponseSchema.parse(res.body);
      expect(items.map((k) => k.id)).toEqual([first.id, second.id]);
    });

    it('returns an empty list for a user without keywords', async () => {
      const res = await as(bob).get('/api/keywords');
      expect(res.body).toEqual({ items: [] });
    });
  });

  describe('DELETE /api/keywords/:id', () => {
    it('deletes the keyword (204), and frees a place under the limit', async () => {
      const keywords = [];
      for (const term of ['a', 'b', 'c']) keywords.push(await create(alice, { ...KEYWORD, term }));

      const res = await as(alice).delete(`/api/keywords/${keywords[1]!.id}`);
      expect(res.status).toBe(204);
      expect(res.text).toBe('');
      expect((await as(alice).get('/api/keywords')).body.items).toHaveLength(2);
      await create(alice, { ...KEYWORD, term: 'd' });
    });

    it("can't delete another user's keyword (404), and leaves it in place", async () => {
      const theirs = await create(bob);
      expectError(await as(alice).delete(`/api/keywords/${theirs.id}`), 404, 'NOT_FOUND');
      expect((await as(bob).get('/api/keywords')).body.items).toHaveLength(1);
    });

    it('404 for an unknown, malformed or already deleted id', async () => {
      const mine = await create(alice);
      await as(alice).delete(`/api/keywords/${mine.id}`);
      for (const id of [mine.id, new ObjectId().toHexString(), 'not-an-id']) {
        expectError(await as(alice).delete(`/api/keywords/${id}`), 404, 'NOT_FOUND');
      }
    });
  });

  describe('GET /api/keywords/:id/rankings', () => {
    /** Stores snapshots directly (in production only the run-commit transaction writes them). */
    async function storeSnapshots(keywordId: string, userId: ObjectId, checkedAt: string[]) {
      await mongo.db.collection(RANKINGS_COLLECTION).insertMany(
        checkedAt.map((iso, i) => ({
          _id: new ObjectId(),
          runId: `rank:${keywordId}:${iso.slice(0, 13)}`,
          keywordId: new ObjectId(keywordId),
          userId,
          slotStart: new Date(iso.slice(0, 13) + ':00:00.000Z'),
          checkedAt: new Date(iso),
          position: i + 1,
          url: `https://example.com/${i}`,
          createdAt: new Date(iso),
        })),
      );
    }
    const CHECKS = [
      '2026-11-28T18:10:00.000Z',
      '2026-11-29T00:10:00.000Z',
      '2026-11-29T06:10:00.000Z',
    ];

    it('returns the history newest first, with only public fields', async () => {
      const mine = await create(alice);
      await storeSnapshots(mine.id, alice.user._id, CHECKS);
      const other = await create(alice, { ...KEYWORD, term: 'other' });
      await storeSnapshots(other.id, alice.user._id, ['2026-11-29T12:10:00.000Z']);

      const res = await as(alice).get(`/api/keywords/${mine.id}/rankings`);
      expect(res.status).toBe(200);
      const { items } = RankingListResponseSchema.parse(res.body);
      expect(items.map((s) => s.checkedAt)).toEqual([...CHECKS].reverse());
      expect(items[0]).toEqual({
        slotStart: '2026-11-29T06:00:00.000Z',
        checkedAt: '2026-11-29T06:10:00.000Z',
        position: 3,
        url: 'https://example.com/2',
      });
      expect(Object.keys(res.body.items[0]).sort()).toEqual([
        'checkedAt',
        'position',
        'slotStart',
        'url',
      ]);
    });

    it('applies from/to to checkedAt, both inclusive, with any explicit timezone', async () => {
      const mine = await create(alice);
      await storeSnapshots(mine.id, alice.user._id, CHECKS);

      const bounded = await as(alice).get(
        `/api/keywords/${mine.id}/rankings?from=2026-11-29T00:10:00.000Z&to=2026-11-29T06:10:00Z`,
      );
      expect(bounded.body.items.map((s: { checkedAt: string }) => s.checkedAt)).toEqual([
        '2026-11-29T06:10:00.000Z',
        '2026-11-29T00:10:00.000Z',
      ]);

      // 11:40 at +05:30 is 06:10 UTC: only the newest check is at or after it.
      const offset = await as(alice).get(
        `/api/keywords/${mine.id}/rankings?from=${encodeURIComponent('2026-11-29T11:40:00+05:30')}`,
      );
      expect(offset.body.items).toHaveLength(1);
    });

    it.each([
      ['a date-time without a timezone', 'from=2026-11-29T06:00:00'],
      ['a date only', 'to=2026-11-29'],
      ['not a date', 'from=yesterday'],
      ['from after to', 'from=2026-11-29T06:00:00Z&to=2026-11-29T05:00:00Z'],
    ])('rejects %s (400)', async (_label, query) => {
      const mine = await create(alice);
      expectError(
        await as(alice).get(`/api/keywords/${mine.id}/rankings?${query}`),
        400,
        'VALIDATION_ERROR',
      );
    });

    it("404 for another user's keyword, even though its history exists", async () => {
      const theirs = await create(bob);
      await storeSnapshots(theirs.id, bob.user._id, CHECKS);
      expectError(await as(alice).get(`/api/keywords/${theirs.id}/rankings`), 404, 'NOT_FOUND');
    });

    it('404 for a deleted keyword (its history stays stored, but is no longer reachable)', async () => {
      const mine = await create(alice);
      await storeSnapshots(mine.id, alice.user._id, CHECKS);
      await as(alice).delete(`/api/keywords/${mine.id}`);

      expectError(await as(alice).get(`/api/keywords/${mine.id}/rankings`), 404, 'NOT_FOUND');
      expect(await mongo.db.collection(RANKINGS_COLLECTION).countDocuments()).toBe(3);
    });

    it('404 for a malformed id', async () => {
      expectError(await as(alice).get('/api/keywords/nope/rankings'), 404, 'NOT_FOUND');
    });
  });

  describe('PUT /api/keywords/:id/page', () => {
    const PAGE = 'https://example.com/shoes';
    const link = (user: TestUser, id: string, url: unknown, target?: Express) =>
      as(user, target).put(`/api/keywords/${id}/page`).send({ url });

    it('links a page, scans it at once, and returns it with the keyword', async () => {
      const keyword = await create(alice);
      expect(keyword.pageUrl).toBeNull();

      const res = await link(alice, keyword.id, PAGE);
      expect(res.status).toBe(200);
      expect(KeywordSchema.parse(res.body)).toEqual({ ...keyword, pageUrl: PAGE });
      expect(enqueuePageScan).toHaveBeenCalledExactlyOnceWith({ userId: alice.user._id }, PAGE);

      const list = await as(alice).get('/api/keywords');
      expect(KeywordListResponseSchema.parse(list.body).items[0]?.pageUrl).toBe(PAGE);
    });

    it('stores one spelling of an address, without the #part', async () => {
      const { id } = await create(alice);
      const res = await link(alice, id, ' HTTPS://Example.com#top ');
      expect(res.body).toMatchObject({ pageUrl: 'https://example.com/' });
    });

    it('unlinks with null and scans nothing', async () => {
      const { id } = await create(alice);
      await link(alice, id, PAGE);
      enqueuePageScan.mockClear();
      const res = await link(alice, id, null);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ pageUrl: null });
      expect(enqueuePageScan).not.toHaveBeenCalled();
    });

    it('accepts the same hosts as the rank check: www and subdomains', async () => {
      const { id } = await create(alice);
      for (const url of ['https://www.example.com/', 'https://blog.example.com/']) {
        expect((await link(alice, id, url)).status).toBe(200);
      }
    });

    it.each([
      ['a page on another site', 'https://other.com/'],
      ['a look-alike host', 'https://notexample.com/'],
      ['not a URL', 'shoes'],
      ['another scheme', 'ftp://example.com/'],
      ['a missing url', undefined],
    ])('rejects %s', async (_name, url) => {
      const { id } = await create(alice);
      expectError(await link(alice, id, url), 400, 'VALIDATION_ERROR');
      expect(enqueuePageScan).not.toHaveBeenCalled();
    });

    it('answers 404 for another user’s, an unknown or a malformed id', async () => {
      const { id } = await create(alice);
      for (const [user, target] of [
        [bob, id],
        [alice, new ObjectId().toHexString()],
        [alice, 'nope'],
      ] as const) {
        expectError(await link(user, target, PAGE), 404, 'NOT_FOUND');
      }
      const list = await as(alice).get('/api/keywords');
      expect(list.body).toMatchObject({ items: [{ pageUrl: null }] });
    });

    it('still links the page if the scan can’t be queued', async () => {
      enqueuePageScan.mockRejectedValue(new Error('redis down'));
      const { id } = await create(alice);
      expect((await link(alice, id, PAGE)).status).toBe(200);
      expect(logError).toHaveBeenCalledOnce();
    });

    it('is limited per user, because each new page starts a scan', async () => {
      const { id } = await create(alice);
      const limited = appWith({ rateLimits: { ...NO_RATE_LIMITS, scanCreations: 1 } });
      expect((await link(alice, id, PAGE, limited)).status).toBe(200);
      expectError(await link(alice, id, PAGE, limited), 429, 'RATE_LIMITED');
    });

    it('shows keywords stored before pages existed', async () => {
      await create(alice);
      await mongo.db.collection(KEYWORDS_COLLECTION).updateMany({}, { $unset: { pageUrl: '' } });
      const list = await as(alice).get('/api/keywords');
      expect(KeywordListResponseSchema.parse(list.body).items[0]?.pageUrl).toBeNull();
    });
  });

  describe('GET /api/keywords/:id/changes', () => {
    const PAGE = 'https://example.com/shoes';
    const changes = (user: TestUser, id: string) => as(user).get(`/api/keywords/${id}/changes`);

    it('returns what changed on the watched page, with a verdict', async () => {
      const { id } = await create(alice);
      await as(alice).put(`/api/keywords/${id}/page`).send({ url: PAGE });
      // Scans 20 days apart: the verdict is the same whatever today's date is.
      const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
      const scan = (days: number, title: string) => {
        const result = perfectResult();
        result.title.text = title;
        return {
          userId: alice.user._id,
          url: PAGE,
          scanStatus: 'completed',
          result,
          completedAt: daysAgo(days),
        };
      };
      const [old, edited] = [scan(30, 'Old'), scan(10, 'New')];
      await mongo.db.collection(SCANS_COLLECTION).insertMany([old, edited]);

      const res = await changes(alice, id);
      expect(res.status).toBe(200);
      expect(ChangeListResponseSchema.parse(res.body)).toEqual(res.body); // no extra fields
      expect(res.body).toEqual({
        pageUrl: PAGE,
        firstScanAt: old.completedAt.toISOString(),
        lastScanAt: edited.completedAt.toISOString(),
        items: [
          {
            since: old.completedAt.toISOString(),
            seenAt: edited.completedAt.toISOString(),
            changes: [{ field: 'title', from: 'Old', to: 'New' }],
            verdict: { kind: 'cant-tell', reason: 'change-date-unclear' },
            otherKeywords: [],
          },
        ],
      });
    });

    it('is empty for a keyword without a watched page', async () => {
      const { id } = await create(alice);
      const res = await changes(alice, id);
      expect(res.body).toEqual({ pageUrl: null, firstScanAt: null, lastScanAt: null, items: [] });
    });

    it('needs a session, and answers 404 for another user’s or a malformed id', async () => {
      const { id } = await create(alice);
      expectError(await request(app).get(`/api/keywords/${id}/changes`), 401, 'UNAUTHENTICATED');
      expectError(await changes(bob, id), 404, 'NOT_FOUND');
      expectError(await changes(alice, 'nope'), 404, 'NOT_FOUND');
    });
  });
});
