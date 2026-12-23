import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  ApiErrorSchema,
  MAX_URL_LENGTH,
  ScanListResponseSchema,
  ScanSchema,
  type ScanResult,
} from '@seo/shared';
import type { Express } from 'express';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { ensureScanIndexes, SCANS_COLLECTION } from '../../src/db/mongo.js';
import { createSafeHttp, type SafeHttpClient } from '../../src/net/safeHttp.js';
import type { ScanFunction } from '../../src/services/scanService.js';
import {
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryMongo,
  type MemoryMongo,
} from '../helpers/memoryMongo.js';
import {
  createTestUser,
  NO_RATE_LIMITS,
  TEST_ORIGIN,
  TEST_SESSION,
  type TestUser,
} from '../helpers/auth.js';
import { startTestServer, stubResolver, type TestServer } from '../net/testServer.js';

const PAGE =
  '<html lang="en"><head><title>API test page</title></head><body><h1>Hi</h1></body></html>';

/**
 * Waiting for a scan to start: under a full parallel test run a request can take more than
 * vi.waitFor's default 1 s just to reach the server, so allow plenty. Resolves as soon as it starts.
 */
const UNTIL_STARTED = { timeout: 10_000 };

/** The logged-in user every request below is sent as (scan routes require a session). */
let alice: TestUser;

function asAlice(target: Express) {
  const agent = request(target);
  return {
    get: (path: string) => agent.get(path).set('Cookie', alice.cookie),
    post: (path: string) => agent.post(path).set('Cookie', alice.cookie).set('Origin', TEST_ORIGIN),
    delete: (path: string) =>
      agent.delete(path).set('Cookie', alice.cookie).set('Origin', TEST_ORIGIN),
  };
}

describe('/api/scans (in-memory MongoDB, local test server)', () => {
  let mongo: MemoryMongo;
  let server: TestServer;
  let http: SafeHttpClient;
  let base: string;
  let app: Express;
  const logError = vi.fn();

  beforeAll(async () => {
    mongo = await startMemoryMongo();
    await ensureScanIndexes(mongo.db);
    server = await startTestServer({
      '/page': (_req, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end(PAGE),
      '/slow-page': (_req, res) => {
        setTimeout(() => res.writeHead(200, { 'Content-Type': 'text/html' }).end(PAGE), 400);
      },
      '/json': (_req, res) => res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}'),
    });
    base = `http://site.test:${server.port}`;
    http = createSafeHttp({
      isAllowedAddress: (ip) => ip === '127.0.0.1',
      allowedPorts: [server.port],
      resolveAll: stubResolver({ 'site.test': ['127.0.0.1'], 'evil.test': ['10.0.0.1'] }),
    });
    app = createApp({
      enqueueRankCheck: null, // rank tracking is not part of these tests
      db: mongo.db,
      http,
      session: TEST_SESSION,
      allowedOrigins: [TEST_ORIGIN],
      rateLimits: NO_RATE_LIMITS,
      logError,
    });
    alice = await createTestUser(mongo.db);
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

  afterAll(async () => {
    await http?.close();
    await server?.close();
    await mongo?.stop();
  });

  beforeEach(async () => {
    await mongo.db.collection(SCANS_COLLECTION).deleteMany({});
    logError.mockClear();
  });

  const scans = () => mongo.db.collection(SCANS_COLLECTION);
  const expectError = (body: unknown, code: string) => {
    const parsed = ApiErrorSchema.parse(body); // always the shared error shape
    expect(parsed.error.code).toBe(code);
    return parsed.error;
  };

  describe('POST /api/scans', () => {
    it('runs the scan, stores it and returns 201 with a completed, schema-valid scan', async () => {
      const res = await asAlice(app)
        .post('/api/scans')
        .send({ url: `${base}/page` });

      expect(res.status).toBe(201);
      const scan = ScanSchema.parse(res.body);
      expect(scan).toMatchObject({
        url: `${base}/page`,
        hostname: 'site.test',
        scanStatus: 'completed',
        scanError: null,
        reportStatus: null,
      });
      expect(scan.result?.title.text).toBe('API test page');
      expect(res.body).not.toHaveProperty('userId'); // internal field stays internal

      const stored = await scans().findOne({ _id: new ObjectId(scan.id) });
      expect(stored).toMatchObject({ userId: alice.owner.userId, scanStatus: 'completed' });
    });

    it.each([
      ['/json', 'NOT_HTML'],
      ['evil', 'BLOCKED_ADDRESS'],
    ])(
      'stores a scanner failure (%s) and returns 201 with scanStatus failed (%s)',
      async (path, code) => {
        const before = server.hits.length;
        const url = path === 'evil' ? `http://evil.test:${server.port}/` : `${base}${path}`;
        const res = await asAlice(app).post('/api/scans').send({ url });

        expect(res.status).toBe(201);
        expect(ScanSchema.parse(res.body)).toMatchObject({
          scanStatus: 'failed',
          scanError: { code },
          result: null,
        });
        if (path === 'evil') expect(server.hits.length).toBe(before); // never contacted
      },
    );

    it('stores an unexpected scanner bug as INTERNAL_ERROR without leaking details', async () => {
      const scan: ScanFunction = () => Promise.reject(new TypeError('secret internal detail'));
      const res = await asAlice(
        createApp({
          enqueueRankCheck: null, // rank tracking is not part of these tests
          db: mongo.db,
          http,
          session: TEST_SESSION,
          allowedOrigins: [TEST_ORIGIN],
          rateLimits: NO_RATE_LIMITS,
          scan,
          logError,
        }),
      )
        .post('/api/scans')
        .send({ url: `${base}/page` });

      expect(res.status).toBe(201);
      expect(res.body.scanError.code).toBe('INTERNAL_ERROR');
      expect(JSON.stringify(res.body)).not.toContain('secret internal detail');
      expect(logError).toHaveBeenCalled();
    });

    it.each([
      [{}, 'missing url'],
      [{ url: 42 }, 'non-string url'],
      [{ url: '' }, 'empty url'],
      [{ url: 'example.com' }, 'no scheme'],
      [{ url: 'ftp://example.com/' }, 'non-http scheme'],
      [{ url: `https://example.com/${'a'.repeat(MAX_URL_LENGTH)}` }, 'too long'],
      [['https://example.com'], 'array body'],
    ])('returns 400 VALIDATION_ERROR for %j (%s) and stores nothing', async (body, _reason) => {
      const res = await asAlice(app).post('/api/scans').send(body);
      expect(res.status).toBe(400);
      const error = expectError(res.body, 'VALIDATION_ERROR');
      expect(error.details?.issues).toBeInstanceOf(Array);
      expect(await scans().countDocuments()).toBe(0);
    });

    it('returns 415 UNSUPPORTED_MEDIA_TYPE for a non-JSON body (CSRF protection)', async () => {
      const res = await asAlice(app)
        .post('/api/scans')
        .set('Content-Type', 'text/plain')
        .send(`url=${base}/page`);
      expect(res.status).toBe(415);
      expectError(res.body, 'UNSUPPORTED_MEDIA_TYPE');
      expect(await scans().countDocuments()).toBe(0);
    });

    it('returns 400 INVALID_JSON for malformed JSON', async () => {
      const res = await asAlice(app)
        .post('/api/scans')
        .set('Content-Type', 'application/json')
        .send('{"url": ');
      expect(res.status).toBe(400);
      expectError(res.body, 'INVALID_JSON');
    });

    it('returns 413 PAYLOAD_TOO_LARGE for an oversized body', async () => {
      const res = await asAlice(app)
        .post('/api/scans')
        .send({ url: `${base}/page`, padding: 'x'.repeat(20_000) });
      expect(res.status).toBe(413);
      expectError(res.body, 'PAYLOAD_TOO_LARGE');
    });

    it('returns 500 SCAN_STATE_CONFLICT when the scan stopped being running before it was saved', async () => {
      // Something else finishes the scan record while the scan is still in progress.
      const scan: ScanFunction = async () => {
        await scans().updateMany(
          { scanStatus: 'running' },
          {
            $set: {
              scanStatus: 'failed',
              scanError: { code: 'X', message: 'y' },
              completedAt: new Date(),
            },
          },
        );
        return { url: `${base}/page` } as unknown as ScanResult;
      };
      const res = await asAlice(
        createApp({
          enqueueRankCheck: null, // rank tracking is not part of these tests
          db: mongo.db,
          http,
          session: TEST_SESSION,
          allowedOrigins: [TEST_ORIGIN],
          rateLimits: NO_RATE_LIMITS,
          scan,
          logError,
        }),
      )
        .post('/api/scans')
        .send({ url: `${base}/page` });

      expect(res.status).toBe(500);
      const error = expectError(res.body, 'SCAN_STATE_CONFLICT');
      expect(error.details?.scanId).toMatch(/^[0-9a-f]{24}$/);
      expect(logError).toHaveBeenCalled();
    });
  });

  describe('client disconnects during a scan', () => {
    it('keeps scanning, saves the result, and leaves nothing running', async () => {
      const listener = app.listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => listener.once('listening', () => resolve()));
      const { port } = listener.address() as AddressInfo;

      const body = JSON.stringify({ url: `${base}/slow-page` }); // the page takes 400 ms
      const req = httpRequest({
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/api/scans',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          cookie: alice.cookie,
          origin: TEST_ORIGIN,
        },
      });
      req.on('error', () => {}); // we abort on purpose
      req.end(body);

      // Wait until the scan has started, then hang up.
      await vi.waitFor(
        async () => expect(await scans().countDocuments({ scanStatus: 'running' })).toBe(1),
        UNTIL_STARTED,
      );
      req.destroy();

      // The scan still completes and is saved.
      await vi.waitFor(
        async () => expect(await scans().countDocuments({ scanStatus: 'completed' })).toBe(1),
        { timeout: 5000 },
      );
      expect(await scans().countDocuments({ scanStatus: 'running' })).toBe(0);
      expect(logError).not.toHaveBeenCalled();

      await new Promise<void>((resolve) => listener.close(() => resolve()));
    });
  });

  describe('GET /api/scans', () => {
    const createScans = async (n: number, path = '/page') => {
      for (let i = 0; i < n; i++)
        await asAlice(app)
          .post('/api/scans')
          .send({ url: `${base}${path}` });
    };

    it('lists schema-valid summaries newest first, without results', async () => {
      await createScans(2);
      await asAlice(app)
        .post('/api/scans')
        .send({ url: `${base}/json` }); // a failed one

      const res = await asAlice(app).get('/api/scans');
      expect(res.status).toBe(200);
      const page = ScanListResponseSchema.parse(res.body);
      expect(page.items.map((s) => s.scanStatus)).toEqual(['failed', 'completed', 'completed']);
      for (const item of res.body.items) expect(item).not.toHaveProperty('result');
      expect(page.nextCursor).toBeNull();
    });

    it('pages with the cursor: default 20, then the rest, without duplicates', async () => {
      await createScans(22);
      const first = ScanListResponseSchema.parse((await asAlice(app).get('/api/scans')).body);
      expect(first.items).toHaveLength(20);
      expect(first.nextCursor).not.toBeNull();

      const second = ScanListResponseSchema.parse(
        (await asAlice(app).get(`/api/scans?cursor=${first.nextCursor}`)).body,
      );
      expect(second.items).toHaveLength(2);
      expect(second.nextCursor).toBeNull();
      const ids = [...first.items, ...second.items].map((s) => s.id);
      expect(new Set(ids).size).toBe(22);
    });

    it('filters by hostname (case-insensitive) and respects limit', async () => {
      await createScans(3);
      const res = await asAlice(app).get('/api/scans?hostname=SITE.TEST&limit=2');
      expect(res.status).toBe(200);
      expect(res.body.items).toHaveLength(2);
      expect((await asAlice(app).get('/api/scans?hostname=other.test')).body.items).toHaveLength(0);
    });

    it('the hostname filter ignores a leading "www." in both directions', async () => {
      const insert = (hostname: string) =>
        scans().insertOne({
          userId: alice.owner.userId,
          url: `https://${hostname}/`,
          hostname,
          scanStatus: 'running',
          scanError: null,
          reportStatus: null,
          result: null,
          createdAt: new Date(),
          startedAt: new Date(),
          completedAt: null,
        });
      await insert('www.youtube.com');
      await insert('youtube.com');
      await insert('music.youtube.com');
      const hosts = async (q: string) =>
        (await asAlice(app).get(`/api/scans?hostname=${q}`)).body.items
          .map((s: { hostname: string }) => s.hostname)
          .sort();
      expect(await hosts('youtube.com')).toEqual(['www.youtube.com', 'youtube.com']);
      expect(await hosts('WWW.YouTube.com')).toEqual(['www.youtube.com', 'youtube.com']);
      expect(await hosts('music.youtube.com')).toEqual(['music.youtube.com']);
    });

    it("never lists another owner's scans", async () => {
      await createScans(1);
      await scans().insertOne({
        userId: new ObjectId(),
        url: 'https://private.example/',
        hostname: 'private.example',
        scanStatus: 'running',
        scanError: null,
        reportStatus: null,
        result: null,
        createdAt: new Date(),
        startedAt: new Date(),
        completedAt: null,
      });
      const res = await asAlice(app).get('/api/scans');
      expect(res.body.items.map((s: { hostname: string }) => s.hostname)).toEqual(['site.test']);
    });

    it.each([
      ['limit=0', 'limit below 1'],
      ['limit=101', 'limit above 100'],
      ['limit=abc', 'non-numeric limit'],
      ['limit=1.5', 'fractional limit'],
      ['limit=1&limit=2', 'repeated limit'],
      ['cursor=not-an-id', 'malformed cursor'],
    ])('returns 400 VALIDATION_ERROR for ?%s (%s)', async (query, _reason) => {
      const res = await asAlice(app).get(`/api/scans?${query}`);
      expect(res.status).toBe(400);
      expectError(res.body, 'VALIDATION_ERROR');
    });
  });

  describe('GET /api/scans/:id', () => {
    it('returns the full, schema-valid scan', async () => {
      const created = (
        await asAlice(app)
          .post('/api/scans')
          .send({ url: `${base}/page` })
      ).body;
      const res = await asAlice(app).get(`/api/scans/${created.id}`);
      expect(res.status).toBe(200);
      expect(ScanSchema.parse(res.body)).toEqual(ScanSchema.parse(created));
    });

    it.each([
      [new ObjectId().toHexString(), 'unknown id'],
      ['not-an-id', 'malformed id'],
      ['aaaaaaaaaaaa', '12-character id the driver would accept'],
    ])('returns 404 NOT_FOUND for %s (%s)', async (id, _reason) => {
      const res = await asAlice(app).get(`/api/scans/${id}`);
      expect(res.status).toBe(404);
      expectError(res.body, 'NOT_FOUND');
    });

    it("returns 404 for another owner's scan", async () => {
      const { insertedId } = await scans().insertOne({
        userId: new ObjectId(),
        url: 'https://private.example/',
        hostname: 'private.example',
        scanStatus: 'failed',
        scanError: { code: 'TIMEOUT', message: 't' },
        reportStatus: null,
        result: null,
        createdAt: new Date(),
        startedAt: new Date(),
        completedAt: new Date(),
      });
      const res = await asAlice(app).get(`/api/scans/${insertedId.toHexString()}`);
      expect(res.status).toBe(404);
      expectError(res.body, 'NOT_FOUND');
    });

    it('returns a generic 500 if stored data fails response validation (a server bug)', async () => {
      const { insertedId } = await scans().insertOne({
        userId: alice.owner.userId,
        url: 'https://example.com/',
        hostname: 'example.com',
        scanStatus: 'corrupted',
        scanError: null,
        reportStatus: null,
        result: null,
        createdAt: new Date(),
        startedAt: new Date(),
        completedAt: null,
      });
      const res = await asAlice(app).get(`/api/scans/${insertedId.toHexString()}`);
      expect(res.status).toBe(500);
      expect(expectError(res.body, 'INTERNAL_ERROR').message).toBe('An unexpected error occurred');
      expect(JSON.stringify(res.body)).not.toContain('corrupted');
      expect(logError).toHaveBeenCalled();
    });
  });

  describe('everything else', () => {
    it.each([
      ['get', '/api/unknown'],
      ['get', '/'],
      ['post', '/api/health'],
      ['delete', '/api/scans/665f1c2e9b1d4a0012345678'],
    ] as const)('%s %s returns 404 NOT_FOUND in the shared shape', async (method, path) => {
      const res = await asAlice(app)[method](path);
      expect(res.status).toBe(404);
      expectError(res.body, 'NOT_FOUND');
    });

    it('does not advertise the framework', async () => {
      const res = await asAlice(app).get('/api/scans');
      expect(res.headers['x-powered-by']).toBeUndefined();
    });
  });
});
