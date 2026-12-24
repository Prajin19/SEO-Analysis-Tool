import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { ScanSchema } from '@seo/shared';
import { ObjectId } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  connectMongo,
  SCAN_INDEXES,
  SCANS_COLLECTION,
  USER_INDEXES,
  USERS_COLLECTION,
} from '../src/db/mongo.js';
import { createSafeHttp, type SafeHttpClient } from '../src/net/safeHttp.js';
import { createRankQueue, RANK_JOB, TICK_SCHEDULER_ID } from '../src/queue/rankQueue.js';
import type { RankingOptions } from '../src/queue/ranking.js';
import { closeRedis, connectRedis, createRedis } from '../src/queue/redis.js';
import { startServer, type RunningServer, type StartServerOptions } from '../src/server.js';
import {
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryMongo,
  type MemoryMongo,
} from './helpers/memoryMongo.js';
import { createTestUser, TEST_ORIGIN, TEST_SESSION, type TestUser } from './helpers/auth.js';
import { assertLocalRedisUrl, startRedisProxy, TEST_REDIS_URL } from './helpers/redis.js';
import { startTestServer, stubResolver, type TestServer } from './net/testServer.js';

const PAGE = '<html lang="en"><head><title>Server test</title></head><body></body></html>';

/**
 * Waiting for a scan to start: under a full parallel test run a request can take more than
 * vi.waitFor's default 1 s just to reach the server, so allow plenty. Resolves as soon as it starts.
 */
const UNTIL_STARTED = { timeout: 10_000 };

describe('startServer / stop (in-memory MongoDB)', () => {
  let mongo: MemoryMongo;
  let site: TestServer;
  let base: string;
  let user: TestUser; // scan routes require a session
  const dbName = `server_test_${new ObjectId().toHexString()}`;

  beforeAll(async () => {
    mongo = await startMemoryMongo();
    site = await startTestServer({
      '/page': (_req, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end(PAGE),
      '/slow-page': (_req, res) => {
        setTimeout(() => res.writeHead(200, { 'Content-Type': 'text/html' }).end(PAGE), 500);
      },
      '/very-slow-page': (_req, res) => {
        setTimeout(() => res.writeHead(200, { 'Content-Type': 'text/html' }).end(PAGE), 1500);
      },
    });
    base = `http://site.test:${site.port}`;
    user = await createTestUser(mongo.client.db(dbName));
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

  afterAll(async () => {
    await site?.close();
    await mongo?.stop();
  });

  const db = () => mongo.client.db(dbName);
  const scans = () => db().collection(SCANS_COLLECTION);

  beforeEach(async () => {
    await scans().deleteMany({});
  });

  /** A test HTTP client that may reach only the local test site; close/destroy are spied on. */
  function testHttp(): SafeHttpClient & {
    closeSpy: ReturnType<typeof vi.fn>;
    destroySpy: ReturnType<typeof vi.fn>;
  } {
    const client = createSafeHttp({
      isAllowedAddress: (ip) => ip === '127.0.0.1',
      allowedPorts: [site.port],
      resolveAll: stubResolver({ 'site.test': ['127.0.0.1'] }),
    });
    const closeSpy = vi.fn(() => client.close());
    const destroySpy = vi.fn(() => client.destroy());
    return {
      request: (url, opts) => client.request(url, opts),
      close: closeSpy,
      destroy: destroySpy,
      closeSpy,
      destroySpy,
    };
  }

  /** Wraps connectMongo so the test can see when the connection is closed. */
  function spyConnect() {
    const closeSpy = vi.fn<() => Promise<void>>();
    const connect: typeof connectMongo = async (uri, name, opts) => {
      const connection = await connectMongo(uri, name, opts);
      closeSpy.mockImplementation(() => connection.close());
      return { ...connection, close: closeSpy };
    };
    return { connect, closeSpy };
  }

  async function start(overrides: Partial<StartServerOptions> = {}) {
    const http = testHttp();
    const { connect, closeSpy: mongoClose } = spyConnect();
    const log = vi.fn();
    const logError = vi.fn();
    const server = await startServer({
      session: TEST_SESSION,
      allowedOrigins: [TEST_ORIGIN],
      mongoUri: mongo.uri, // the local in-memory server, never Atlas
      dbName,
      port: 0,
      host: '127.0.0.1',
      connect,
      createHttp: () => http,
      log,
      logError,
      ...overrides,
    });
    const api = `http://127.0.0.1:${server.port}`;
    return { server, api, http, mongoClose, log, logError };
  }

  const postScan = (api: string, url: string, signal?: AbortSignal) =>
    fetch(`${api}/api/scans`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: user.cookie, origin: TEST_ORIGIN },
      body: JSON.stringify({ url }),
      signal,
    });

  describe('startup', () => {
    it('serves requests once started', async () => {
      const { server, api } = await start();
      const res = await fetch(`${api}/api/health`);
      expect(res.status).toBe(200);
      await server.stop();
    });

    it('runs in order: connect → indexes → interrupted-scan cleanup → HTTP client → listen', async () => {
      // A scan left running by a "previous" process.
      const { insertedId } = await scans().insertOne({
        userId: null,
        url: `${base}/page`,
        hostname: 'site.test',
        scanStatus: 'running',
        scanError: null,
        reportStatus: null,
        result: null,
        createdAt: new Date(),
        startedAt: new Date(),
        completedAt: null,
      });

      let stateWhenHttpCreated: unknown;
      const http = testHttp();
      const { server, log } = await start({
        createHttp: () => {
          // By the time the HTTP client is created, indexes exist and cleanup has run.
          stateWhenHttpCreated = scans().findOne({ _id: insertedId });
          return http;
        },
      });

      const stored = await (stateWhenHttpCreated as Promise<{
        scanStatus: string;
        scanError: unknown;
      }>);
      expect(stored).toMatchObject({ scanStatus: 'failed', scanError: { code: 'INTERRUPTED' } });
      const indexNames = (await scans().indexes()).map((i) => i.name);
      for (const spec of SCAN_INDEXES) expect(indexNames).toContain(spec.name);
      // The unique email index exists before the server accepts its first registration.
      const userIndexes = await db().collection(USERS_COLLECTION).indexes();
      for (const spec of USER_INDEXES) {
        expect(userIndexes.find((i) => i.name === spec.name)).toMatchObject({
          key: spec.key,
          unique: true,
        });
      }
      expect(log).toHaveBeenCalledWith('Marked 1 interrupted scan(s) as failed');
      await server.stop();
    });
  });

  describe('startup failures clean up what was opened', () => {
    it('fails without creating anything else when MongoDB is unreachable', async () => {
      const createHttp = vi.fn(testHttp);
      await expect(
        startServer({
          session: TEST_SESSION,
          allowedOrigins: [TEST_ORIGIN],
          mongoUri: 'mongodb://127.0.0.1:1/',
          dbName,
          port: 0,
          connect: (uri, name) => connectMongo(uri, name, { serverSelectionTimeoutMS: 300 }),
          createHttp,
          log: vi.fn(),
          logError: vi.fn(),
        }),
      ).rejects.toThrow();
      expect(createHttp).not.toHaveBeenCalled();
    });

    it('closes MongoDB when index creation fails, before creating the HTTP client', async () => {
      // An index with a planned name but a different definition makes ensureScanIndexes fail.
      const conflictDb = `conflict_${new ObjectId().toHexString()}`;
      await mongo.client
        .db(conflictDb)
        .collection(SCANS_COLLECTION)
        .createIndex({ hostname: 1 }, { name: SCAN_INDEXES[0]?.name });
      const createHttp = vi.fn(testHttp);
      const { connect, closeSpy } = spyConnect();

      await expect(
        startServer({
          session: TEST_SESSION,
          allowedOrigins: [TEST_ORIGIN],
          mongoUri: mongo.uri,
          dbName: conflictDb,
          port: 0,
          connect,
          createHttp,
          log: vi.fn(),
          logError: vi.fn(),
        }),
      ).rejects.toThrow();
      expect(createHttp).not.toHaveBeenCalled();
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });

    it('closes the HTTP client and MongoDB when the port is already in use', async () => {
      const blocker = createServer();
      await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
      const { port } = blocker.address() as AddressInfo;
      const http = testHttp();
      const { connect, closeSpy: mongoClose } = spyConnect();

      await expect(
        startServer({
          session: TEST_SESSION,
          allowedOrigins: [TEST_ORIGIN],
          mongoUri: mongo.uri,
          dbName,
          port,
          host: '127.0.0.1',
          connect,
          createHttp: () => http,
          log: vi.fn(),
          logError: vi.fn(),
        }),
      ).rejects.toMatchObject({ code: 'EADDRINUSE' });
      expect(http.closeSpy).toHaveBeenCalledTimes(1);
      expect(mongoClose).toHaveBeenCalledTimes(1);
      // Closed newest first: the HTTP client before MongoDB.
      expect(http.closeSpy.mock.invocationCallOrder[0]).toBeLessThan(
        mongoClose.mock.invocationCallOrder[0] ?? 0,
      );
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    });
  });

  // These tests wait up to UNTIL_STARTED (10 s) for a scan to start, so they need a test
  // timeout above vitest's 5 s default when the full suite runs in parallel.
  describe('graceful shutdown', { timeout: 20_000 }, () => {
    it('lets an in-flight scan finish and respond, refuses new connections, then closes HTTP client and MongoDB', async () => {
      const { server, api, http, mongoClose } = await start();
      const pending = postScan(api, `${base}/slow-page`);
      await vi.waitFor(
        async () => expect(await scans().countDocuments({ scanStatus: 'running' })).toBe(1),
        UNTIL_STARTED,
      );

      const stopped = server.stop();
      await expect(fetch(`${api}/api/health`)).rejects.toThrow(); // no new connections

      const res = await pending;
      expect(res.status).toBe(201);
      expect(ScanSchema.parse(await res.json()).scanStatus).toBe('completed');

      await stopped;
      expect(http.closeSpy).toHaveBeenCalledTimes(1);
      expect(mongoClose).toHaveBeenCalledTimes(1);
      expect(http.closeSpy.mock.invocationCallOrder[0]).toBeLessThan(
        mongoClose.mock.invocationCallOrder[0] ?? 0,
      );
    });

    it('waits for a scan whose client already disconnected, so it is saved before MongoDB closes', async () => {
      const { server, api } = await start();
      const abort = new AbortController();
      postScan(api, `${base}/slow-page`, abort.signal).catch(() => {});
      await vi.waitFor(
        async () => expect(await scans().countDocuments({ scanStatus: 'running' })).toBe(1),
        UNTIL_STARTED,
      );
      abort.abort(); // the client is gone; the scan continues

      await server.stop();
      expect(await scans().countDocuments({ scanStatus: 'completed' })).toBe(1);
      expect(await scans().countDocuments({ scanStatus: 'running' })).toBe(0);
    });

    it('enforces the grace deadline: aborts the slow scan, and it never stays running', async () => {
      const unhandled = vi.fn();
      process.on('unhandledRejection', unhandled);
      try {
        const first = await start({ shutdownGraceMs: 150 });
        postScan(first.api, `${base}/very-slow-page`).catch(() => {}); // the page takes 1.5 s
        await vi.waitFor(
          async () => expect(await scans().countDocuments({ scanStatus: 'running' })).toBe(1),
          UNTIL_STARTED,
        );

        const startedAt = Date.now();
        await first.server.stop();
        expect(Date.now() - startedAt).toBeLessThan(1000); // did not wait for the slow page
        expect(first.log).toHaveBeenCalledWith(expect.stringContaining('1 scan(s) still running'));
        expect(first.http.destroySpy).toHaveBeenCalledTimes(1); // outbound request aborted…
        expect(first.http.closeSpy).not.toHaveBeenCalled(); // …instead of waiting for it

        // Let the cut-off scan settle. Either its markFailed() landed before MongoDB closed
        // (stored as failed), or it was rejected by the closed client and the request error
        // was logged. Neither path may produce an unhandled rejection.
        await vi.waitFor(async () => {
          const failed = await scans().countDocuments({ scanStatus: 'failed' });
          expect(failed === 1 || first.logError.mock.calls.length > 0).toBe(true);
        });
        await new Promise((resolve) => setTimeout(resolve, 50)); // let any stray rejection surface
        expect(unhandled).not.toHaveBeenCalled();
      } finally {
        process.off('unhandledRejection', unhandled);
      }

      // The cut-off scan either saved itself as failed (aborted fetch = NETWORK_ERROR) just
      // before MongoDB closed, or is still `running` and is marked INTERRUPTED on next start.
      const second = await start();
      expect(await scans().countDocuments({ scanStatus: 'running' })).toBe(0);
      const scan = await scans().findOne({});
      expect(scan?.scanStatus).toBe('failed');
      expect(['NETWORK_ERROR', 'INTERRUPTED']).toContain(scan?.scanError?.code);
      await second.server.stop();
    });

    it('is safe to call stop() more than once', async () => {
      const { server, http, mongoClose } = await start();
      const a: Promise<void> = server.stop();
      const b: Promise<void> = server.stop();
      expect(b).toBe(a);
      await a;
      expect(http.closeSpy).toHaveBeenCalledTimes(1);
      expect(mongoClose).toHaveBeenCalledTimes(1);
    });
  });

  it('keeps the RunningServer type minimal', async () => {
    const { server } = await start();
    const keys: (keyof RunningServer)[] = ['port', 'stop'];
    expect(Object.keys(server).sort()).toEqual([...keys].sort());
    await server.stop();
  });

  describe('rank tracking (Redis, queue, worker, scheduler)', () => {
    const keyPrefixBase = `seo-test-${new ObjectId().toHexString()}`;
    const ranking = (overrides: Partial<RankingOptions> = {}): RankingOptions => ({
      redisUrl: TEST_REDIS_URL ?? 'redis://127.0.0.1:6379',
      serperApiKey: 'test-serper-key-1234567890abcdef',
      intervalHours: 6,
      dailyCap: 50,
      createSerper: () => ({ search: vi.fn() }),
      keyPrefix: `${keyPrefixBase}-${new ObjectId().toHexString()}`,
      ...overrides,
    });

    it('fails fast with REDIS_UNAVAILABLE before listening, and closes MongoDB', async () => {
      const createHttp = vi.fn(testHttp);
      const { connect, closeSpy } = spyConnect();
      await expect(
        startServer({
          session: TEST_SESSION,
          allowedOrigins: [TEST_ORIGIN],
          mongoUri: mongo.uri,
          dbName,
          port: 0,
          connect,
          createHttp,
          log: vi.fn(),
          logError: vi.fn(),
          ranking: ranking({ redisUrl: 'redis://user:sup3r-secret@127.0.0.1:1' }),
        }),
      ).rejects.toMatchObject({ code: 'REDIS_UNAVAILABLE', message: 'Could not connect to Redis' });
      expect(createHttp).not.toHaveBeenCalled(); // never got as far as the HTTP client
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });

    describe.skipIf(!TEST_REDIS_URL)(
      'with a real local Redis (TEST_REDIS_URL)',
      { timeout: 20_000 },
      () => {
        async function withQueue<T>(
          keyPrefix: string,
          fn: (q: ReturnType<typeof createRankQueue>) => Promise<T>,
        ) {
          const redis = createRedis(TEST_REDIS_URL as string);
          await connectRedis(redis);
          const queue = createRankQueue(redis, keyPrefix);
          try {
            return await fn(queue);
          } finally {
            await queue.obliterate({ force: true });
            await queue.close();
            await closeRedis(redis);
          }
        }

        beforeAll(() => assertLocalRedisUrl(TEST_REDIS_URL as string));
        afterAll(async () => {
          const redis = createRedis(TEST_REDIS_URL as string);
          await connectRedis(redis);
          const keys = await redis.keys(`${keyPrefixBase}*`); // the page-scan queue's keys
          if (keys.length > 0) await redis.del(...keys);
          await closeRedis(redis);
        });

        // Both tests connect through a proxy that watches exactly the server's own Redis
        // connections (a global count would also see other test files' connections).

        it('starts the worker and the tick scheduler, and stop() closes every Redis connection', async () => {
          const proxy = await startRedisProxy(TEST_REDIS_URL as string);
          try {
            const options = ranking({ redisUrl: proxy.url });
            const { server, api, log } = await start({ ranking: options });

            expect((await fetch(`${api}/api/health`)).status).toBe(200);
            expect(log).toHaveBeenCalledWith(expect.stringContaining('Rank tracking started'));
            expect(proxy.openToRedis()).toBeGreaterThan(0);
            await withQueue(options.keyPrefix as string, async (queue) => {
              expect(await queue.getJobScheduler(TICK_SCHEDULER_ID)).toMatchObject({
                pattern: '5 */6 * * *',
                tz: 'UTC',
              });
            });

            await server.stop();
            await vi.waitFor(() => expect(proxy.openSockets()).toBe(0), { timeout: 5_000 });
            expect(proxy.openToRedis()).toBe(0);
          } finally {
            await proxy.close();
          }
        });

        it('POST /api/keywords enqueues exactly one rank job through the real server wiring', async () => {
          // The worker doesn't run here (autorun: false), so the job stays in the queue to inspect.
          const options = ranking({ workerOptions: { autorun: false } });
          const { server, api } = await start({ ranking: options });
          try {
            const res = await fetch(`${api}/api/keywords`, {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                cookie: user.cookie,
                origin: TEST_ORIGIN,
              },
              body: JSON.stringify({ term: 'running shoes', targetDomain: 'example.com' }),
            });
            expect(res.status).toBe(201);
            const { id } = (await res.json()) as { id: string };

            await withQueue(options.keyPrefix as string, async (queue) => {
              const jobs = (await queue.getJobs(['waiting'])).filter((j) => j.name === RANK_JOB);
              expect(jobs).toHaveLength(1);
              const data = jobs[0]?.data as { keywordId: string; slotStart: string };
              expect(data.keywordId).toBe(id);
              expect(data.slotStart).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}$/);
              expect(jobs[0]?.id).toBe(`rank-${id}-${data.slotStart}`); // the deterministic id
            });
          } finally {
            await server.stop();
          }
        });

        it('scans a page as soon as it is linked, without asking for a report', async () => {
          const { server, api, log } = await start({
            ranking: ranking({ workerOptions: { autorun: false } }),
            reports: {
              redisUrl: TEST_REDIS_URL as string,
              gemini: null,
              dailyCap: 1,
              keyPrefix: `${keyPrefixBase}-r`,
            },
          });
          try {
            const send = (method: string, path: string, body: object) =>
              fetch(`${api}/api/keywords${path}`, {
                method,
                headers: {
                  'content-type': 'application/json',
                  cookie: user.cookie,
                  origin: TEST_ORIGIN,
                },
                body: JSON.stringify(body),
              });
            const created = await send('POST', '', { term: 'watched', targetDomain: 'site.test' });
            const { id } = (await created.json()) as { id: string };
            const linked = await send('PUT', `/${id}/page`, { url: `${base}/page` });
            expect(linked.status).toBe(200);
            await vi.waitFor(async () => {
              expect(
                await scans()
                  .find({ url: `${base}/page` })
                  .toArray(),
              ).toMatchObject([
                { scanStatus: 'completed', reportStatus: null, userId: user.user._id },
              ]);
            }, UNTIL_STARTED);
            expect(log).toHaveBeenCalledWith('Daily page scans started (0 linked page(s))');
          } finally {
            await server.stop();
          }
        });

        it('a failure while starting the worker closes the server, Redis and MongoDB', async () => {
          const proxy = await startRedisProxy(TEST_REDIS_URL as string);
          const http = testHttp();
          const { connect, closeSpy: mongoClose } = spyConnect();
          // BullMQ rejects this, so start() fails after Redis connected and the server listened.
          const options = ranking({ redisUrl: proxy.url, workerOptions: { concurrency: 0 } });
          try {
            await expect(
              startServer({
                session: TEST_SESSION,
                allowedOrigins: [TEST_ORIGIN],
                mongoUri: mongo.uri,
                dbName,
                port: 0,
                host: '127.0.0.1',
                connect,
                createHttp: () => http,
                log: vi.fn(),
                logError: vi.fn(),
                ranking: options,
              }),
            ).rejects.toThrow('concurrency must be a finite number greater than 0');
            expect(http.closeSpy).toHaveBeenCalledTimes(1);
            expect(mongoClose).toHaveBeenCalledTimes(1);
            expect(proxy.accepted()).toBeGreaterThan(0); // Redis had been connected
            await vi.waitFor(() => expect(proxy.openSockets()).toBe(0), { timeout: 5_000 });
            expect(proxy.openToRedis()).toBe(0);
            await withQueue(options.keyPrefix as string, async () => {});
          } finally {
            await proxy.close();
          }
        });
      },
    );
  });
});
