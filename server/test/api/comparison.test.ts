import { ApiErrorSchema, ComparisonResponseSchema } from '@seo/shared';
import type { Express } from 'express';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type AppDeps } from '../../src/app.js';
import { COMPARISONS_COLLECTION, RANKINGS_COLLECTION } from '../../src/db/mongo.js';
import { createKeywordRepository } from '../../src/models/keywordRepository.js';
import {
  createRankingRepository,
  type NewSnapshot,
  type RankedPage,
} from '../../src/models/rankingRepository.js';
import { createSafeHttp, type SafeHttpClient } from '../../src/net/safeHttp.js';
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
import { startTestServer, stubResolver, type Handler, type TestServer } from '../net/testServer.js';

const CHECKED = new Date('2026-12-24T01:10:00.000Z');
const FILLER = 'Enough words for this page to be read as a page with some real text on it. '.repeat(
  3,
);

const html =
  (body: string): Handler =>
  (_req, res) =>
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(`${body}<p>${FILLER}</p>`);
const GOOD = '<title>Running shoes</title><h1>Running shoes</h1>';

describe('/api/keywords/:id/comparison (in-memory MongoDB, local server)', () => {
  let mongo: MemoryMongo;
  let server: TestServer;
  let http: SafeHttpClient;
  let alice: TestUser;
  let bob: TestUser;
  let app: Express;
  let keywordId: ObjectId;

  const site = (host: string, path: string) => `http://${host}.test:${server.port}${path}`;
  const appWith = (overrides: Partial<AppDeps> = {}) =>
    createApp({
      db: mongo.db,
      http,
      session: TEST_SESSION,
      allowedOrigins: [TEST_ORIGIN],
      rateLimits: NO_RATE_LIMITS,
      enqueueRankCheck: null,
      ...overrides,
    });
  const path = () => `/api/keywords/${keywordId.toHexString()}/comparison`;
  const get = (user = alice) => request(app).get(path()).set('Cookie', user.cookie);
  const compare = (user = alice, target = app) =>
    request(target).post(path()).set('Cookie', user.cookie).set('Origin', TEST_ORIGIN);
  const owner = () => alice.owner;

  /** Stores one rank check. */
  const ranked = (overrides: Partial<NewSnapshot> = {}) =>
    createRankingRepository(mongo.db).insertSnapshot({
      runId: `run-${new ObjectId().toHexString()}`,
      keywordId,
      userId: alice.owner.userId,
      slotStart: CHECKED,
      checkedAt: CHECKED,
      position: 5,
      url: site('mine', '/plain'),
      pagesAbove: above('a', 'b', 'c', 'd'),
      ...overrides,
    });
  const above = (...hosts: string[]): RankedPage[] =>
    hosts.map((host, i) => ({ position: i + 1, url: site(host, '/good') }));

  beforeAll(async () => {
    mongo = await startMemoryMongo();
    alice = await createTestUser(mongo.db);
    bob = await createTestUser(mongo.db);
    server = await startTestServer({
      '/robots.txt': (req, res) =>
        req.headers.host?.startsWith('closed.')
          ? res.writeHead(200).end('User-agent: *\nDisallow: /')
          : res.writeHead(404).end(),
      '/good': html(GOOD),
      '/plain': html('<title>Running shoes</title><h1>Welcome</h1><p>Our running shoes</p>'),
    });
    const hosts = ['mine', 'a', 'b', 'c', 'd', 'closed'];
    http = createSafeHttp({
      isAllowedAddress: (ip) => ip === '127.0.0.1',
      allowedPorts: [server.port],
      resolveAll: stubResolver(
        Object.fromEntries(
          [...hosts, 'www.a'].map((h) => [`${h}.test`, ['127.0.0.1']] as [string, string[]]),
        ),
      ),
    });
    app = appWith();
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

  afterAll(async () => {
    await http?.close();
    await server?.close();
    await mongo?.stop();
  });

  beforeEach(async () => {
    for (const name of ['keywords', RANKINGS_COLLECTION, COMPARISONS_COLLECTION]) {
      await mongo.db.collection(name).deleteMany({});
    }
    server.hits.length = 0;
    const keyword = await createKeywordRepository(mongo.db).create(owner(), {
      term: 'running shoes',
      targetDomain: 'mine.test',
      country: 'us',
    });
    keywordId = keyword._id;
  });

  const visited = () =>
    server.hits
      .filter((hit) => hit.path !== '/robots.txt')
      .map((hit) => hit.host.split('.test')[0]);

  it('compares the ranking page with the top three and stores the result', async () => {
    await ranked();
    const res = await compare();
    expect(res.status).toBe(200);
    const { obstacle, comparison } = ComparisonResponseSchema.parse(res.body);
    expect(obstacle).toBeNull();
    expect(comparison).toMatchObject({
      rankedAt: CHECKED.toISOString(),
      yours: {
        position: 5,
        url: site('mine', '/plain'),
        facts: { keywordInHeading: false },
        texts: { title: 'Running shoes', heading: 'Welcome' },
      },
      gaps: [{ feature: 'keywordInHeading', have: 3, read: 3 }],
    });
    expect(comparison!.others.map(({ position, url }) => [position, url])).toEqual([
      [1, site('a', '/good')],
      [2, site('b', '/good')],
      [3, site('c', '/good')],
    ]);
    expect(visited().sort()).toEqual(['a', 'b', 'c', 'mine']);

    expect((await get()).body).toEqual(res.body);
    expect(visited()).toHaveLength(4); // reading the stored result visits nobody
  });

  it('uses the newest check, and replaces the stored comparison', async () => {
    await ranked({ checkedAt: new Date('2026-12-23T01:10:00.000Z'), pagesAbove: above('d') });
    await ranked({ position: 3, pagesAbove: above('a', 'b') });
    await compare();
    const { comparison } = ComparisonResponseSchema.parse((await compare()).body);
    expect(comparison!.others).toHaveLength(2);
    expect(comparison!.yours.position).toBe(3);
    expect(await mongo.db.collection(COMPARISONS_COLLECTION).countDocuments()).toBe(1);
  });

  it('takes one page per site, so one site’s habit can’t look like a pattern', async () => {
    await ranked({ pagesAbove: above('a', 'www.a', 'a', 'b') });
    const { comparison } = ComparisonResponseSchema.parse((await compare()).body);
    expect(comparison!.others.map(({ position }) => position)).toEqual([1, 4]);
  });

  it('shows a page that can’t be read, and doesn’t count it', async () => {
    await ranked({ pagesAbove: above('a', 'closed', 'b') });
    const { comparison } = ComparisonResponseSchema.parse((await compare()).body);
    expect(comparison!.others[1]).toMatchObject({ facts: null, unreadable: 'not-allowed' });
    expect(comparison!.gaps).toEqual([{ feature: 'keywordInHeading', have: 2, read: 2 }]);
    expect(visited()).not.toContain('closed');
  });

  it('lists no gaps when the user’s own page can’t be read', async () => {
    await ranked({ url: site('mine', '/missing') });
    const { comparison } = ComparisonResponseSchema.parse((await compare()).body);
    expect(comparison!.yours.facts).toBeNull();
    expect(comparison!.gaps).toEqual([]);
  });

  it('uses the watched page when the site isn’t in the top 10', async () => {
    await ranked({ position: null, url: null });
    await createKeywordRepository(mongo.db).setPage(owner(), keywordId, site('mine', '/good'));
    const { comparison } = ComparisonResponseSchema.parse((await compare()).body);
    expect(comparison!.yours).toMatchObject({ position: null, url: site('mine', '/good') });
  });

  it.each([
    ['not-checked', null],
    ['at-the-top', { position: 1, pagesAbove: [] }],
    ['nothing-found', { position: null, url: null, pagesAbove: [] }],
    ['no-page', { position: null, url: null }],
  ] as const)('says why it can’t compare: %s', async (obstacle, snapshot) => {
    if (snapshot) await ranked({ ...snapshot } as Partial<NewSnapshot>);
    expect((await get()).body).toEqual({ obstacle, comparison: null });
    const res = await compare();
    expect(res.status).toBe(409);
    expect(ApiErrorSchema.parse(res.body).error).toMatchObject({
      code: 'COMPARISON_NOT_POSSIBLE',
      details: { obstacle },
    });
    expect(server.hits).toEqual([]);
  });

  it('treats a check from before the pages were saved as not checked', async () => {
    await ranked();
    await mongo.db.collection(RANKINGS_COLLECTION).updateMany({}, { $unset: { pagesAbove: '' } });
    expect((await get()).body).toMatchObject({ obstacle: 'not-checked' });
  });

  it('is private to the keyword’s owner', async () => {
    await ranked();
    await compare();
    server.hits.length = 0;
    expect((await get(bob)).status).toBe(404);
    expect((await compare(bob)).status).toBe(404);
    expect((await request(app).get(path())).status).toBe(401);
    expect(server.hits).toEqual([]);
  });

  it('allows 5 comparisons an hour', async () => {
    const limited = appWith({ rateLimits: { ...NO_RATE_LIMITS, comparisons: 5 } });
    for (let i = 0; i < 5; i++) expect((await compare(alice, limited)).status).toBe(409);
    expect((await compare(alice, limited)).status).toBe(429);
    expect((await get()).status).toBe(200);
  });
});
