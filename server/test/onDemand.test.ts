import { randomUUID } from 'node:crypto';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { KEYWORDS_COLLECTION, RANKINGS_COLLECTION, SCANS_COLLECTION } from '../src/db/mongo.js';
import { connectOnDemand, type OnDemandServer } from '../src/onDemand.js';
import { closeRedis, connectRedis, createRedis } from '../src/queue/redis.js';
import { GeminiError } from '../src/report/geminiClient.js';
import { createTestUser, TEST_ORIGIN, TEST_SESSION, type TestUser } from './helpers/auth.js';
import {
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryReplSet,
  type MemoryMongo,
} from './helpers/memoryMongo.js';
import { assertLocalRedisUrl, TEST_REDIS_URL } from './helpers/redis.js';
import { resultWithIssues } from './helpers/scanResult.js';

const CRON_SECRET = 'test-cron-value-0123456789abcdefghij';
const ANSWER = {
  summary: 'Fix the broken link first.',
  items: [
    {
      section: 'links',
      priority: 'high',
      title: 'Broken link',
      explanation: 'Dead end.',
      fix: 'Update it.',
    },
  ],
};

describe.skipIf(!TEST_REDIS_URL)(
  'the API on a host that only runs during requests (local Redis)',
  { timeout: 30_000 },
  () => {
    const prefix = `test-${randomUUID()}`;
    let mongo: MemoryMongo;
    let user: TestUser;
    let servers: OnDemandServer[] = [];

    beforeAll(async () => {
      assertLocalRedisUrl(TEST_REDIS_URL as string);
      mongo = await startMemoryReplSet();
      user = await createTestUser(mongo.db);
    }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

    afterEach(async () => {
      await Promise.all(servers.map((server) => server.close()));
      servers = [];
    });

    afterAll(async () => {
      const redis = createRedis(TEST_REDIS_URL as string);
      await connectRedis(redis);
      const keys = await redis.keys(`${prefix}*`);
      if (keys.length > 0) await redis.del(...keys);
      await closeRedis(redis);
      await mongo?.stop();
    });

    /** One copy of the server. Copies share MongoDB and Redis, like on Vercel. */
    async function start({
      search = vi.fn(async () => ({
        organic: [{ position: 3, link: 'https://example.com/a', title: 'Ours' }],
      })),
      generateJson = vi.fn(async (): Promise<unknown> => ANSWER),
    } = {}) {
      const background: Promise<unknown>[] = [];
      const server = await connectOnDemand({
        mongoUri: mongo.uri,
        dbName: mongo.db.databaseName,
        session: TEST_SESSION,
        allowedOrigins: [TEST_ORIGIN],
        trustProxy: 1,
        cronSecret: CRON_SECRET,
        keepAlive: (work) => void background.push(work),
        scan: () => Promise.resolve(resultWithIssues()),
        limitPrefix: `${prefix}:limit:`,
        ranking: {
          redisUrl: TEST_REDIS_URL as string,
          serperApiKey: 'unused',
          intervalHours: 24,
          dailyCap: 50,
          createSerper: () => ({ search }),
          keyPrefix: `${prefix}-rank`,
        },
        reports: {
          redisUrl: TEST_REDIS_URL as string,
          gemini: { apiKey: 'unused', model: 'test-model' },
          dailyCap: 50,
          createGemini: ({ model }) => ({ model, generateJson }),
          keyPrefix: `${prefix}-report`,
          backoffMs: 50,
          workerOptions: { limiter: { max: 10, duration: 100 } },
        },
        pageScanKeyPrefix: `${prefix}-page`,
        log: () => {},
        logError: () => {},
      });
      servers.push(server);
      return { ...server, background, search, generateJson };
    }

    const post = (server: OnDemandServer, path: string, body: object) =>
      request(server.app)
        .post(path)
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', user.cookie)
        .send(body);
    const daily = (server: OnDemandServer, authorization?: string) => {
      const req = request(server.app).get('/api/cron/daily');
      return authorization ? req.set('Authorization', authorization) : req;
    };

    it('answers a scan at once, then writes its report in the background, retrying if needed', async () => {
      const generateJson = vi
        .fn(async (): Promise<unknown> => ANSWER)
        .mockRejectedValueOnce(new GeminiError('GEMINI_UNAVAILABLE', 'try later'));
      const server = await start({ generateJson });

      const created = await post(server, '/api/scans', { url: 'https://example.com/' });
      expect(created.status).toBe(201);
      expect(server.background).toHaveLength(1);
      await Promise.all(server.background);

      const { id } = created.body as { id: string };
      const scan = await mongo.db.collection(SCANS_COLLECTION).findOne({ _id: new ObjectId(id) });
      expect(scan).toMatchObject({ reportStatus: 'completed', report: { source: 'ai' } });
      expect(generateJson).toHaveBeenCalledTimes(2);
    });

    it('checks a new keyword in the background, and the daily call adds nothing in the same slot', async () => {
      const server = await start();
      const created = await post(server, '/api/keywords', {
        term: 'running shoes',
        targetDomain: 'example.com',
      });
      expect(created.status).toBe(201);
      await Promise.all(server.background);

      const keywordId = new ObjectId((created.body as { id: string }).id);
      const rows = () => mongo.db.collection(RANKINGS_COLLECTION).find({ keywordId }).toArray();
      expect(await rows()).toMatchObject([{ position: 3 }]);

      expect((await daily(server, `Bearer ${CRON_SECRET}`)).status).toBe(204);
      expect(await rows()).toHaveLength(1);
      expect(server.search).toHaveBeenCalledOnce();
    });

    it('the daily call checks due keywords and finishes reports left open; two copies do it once', async () => {
      const [first, second] = await Promise.all([start(), start()]);
      const { insertedId } = await mongo.db.collection(SCANS_COLLECTION).insertOne({
        userId: user.user._id,
        url: 'https://example.com/',
        hostname: 'example.com',
        scanStatus: 'completed',
        reportStatus: 'pending',
        result: resultWithIssues(),
        scanError: null,
        startedAt: new Date(),
        completedAt: new Date(),
      });
      const keywords = mongo.db.collection(KEYWORDS_COLLECTION);
      await keywords.updateMany({}, { $set: { nextCheckAt: new Date(0) } });
      await mongo.db.collection(RANKINGS_COLLECTION).deleteMany({});
      const redis = createRedis(TEST_REDIS_URL as string);
      await connectRedis(redis);
      const old = await redis.keys(`${prefix}-rank*`); // forget today's finished jobs and cache
      if (old.length > 0) await redis.del(...old);
      await closeRedis(redis);

      const auth = `Bearer ${CRON_SECRET}`;
      const answers = await Promise.all([daily(first, auth), daily(second, auth)]);
      expect(answers.map((res) => res.status)).toEqual([204, 204]);

      expect(await mongo.db.collection(RANKINGS_COLLECTION).countDocuments()).toBe(
        await keywords.countDocuments(),
      );
      expect(first.search.mock.calls.length + second.search.mock.calls.length).toBe(1);
      const scan = await mongo.db.collection(SCANS_COLLECTION).findOne({ _id: insertedId });
      expect(scan?.reportStatus).toBe('completed');
    });

    it('scans a linked page in the background, then once a day, never asking the AI', async () => {
      const [first, second] = await Promise.all([start(), start()]);
      const keywords = mongo.db.collection(KEYWORDS_COLLECTION);
      const keyword = await keywords.findOne({ userId: user.user._id });
      const pageUrl = 'https://example.com/watched';
      const linked = await request(first.app)
        .put(`/api/keywords/${keyword!._id.toHexString()}/page`)
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', user.cookie)
        .send({ url: pageUrl });
      expect(linked.status).toBe(200);
      await Promise.all(first.background);

      const scans = mongo.db.collection(SCANS_COLLECTION);
      const found = () => scans.find({ url: pageUrl }).toArray();
      expect(await found()).toMatchObject([{ scanStatus: 'completed', reportStatus: null }]);

      const auth = `Bearer ${CRON_SECRET}`;
      await daily(first, auth); // already scanned today
      expect(await found()).toHaveLength(1);

      await scans.updateMany({ url: pageUrl }, { $set: { completedAt: new Date(0) } });
      const redis = createRedis(TEST_REDIS_URL as string);
      await connectRedis(redis);
      const old = await redis.keys(`${prefix}-page*`); // as if today's jobs never ran
      if (old.length > 0) await redis.del(...old);
      await closeRedis(redis);
      await Promise.all([daily(first, auth), daily(second, auth)]);
      expect(await found()).toHaveLength(2);
      expect(first.generateJson).not.toHaveBeenCalled();
    });

    it.each([[undefined], ['Bearer wrong'], [CRON_SECRET], ['Bearer ']])(
      'the daily call answers 401 for authorization %s',
      async (authorization) => {
        const server = await start();
        expect((await daily(server, authorization)).status).toBe(401);
      },
    );

    it('counts login attempts across copies, per visitor address', async () => {
      const [first, second] = await Promise.all([start(), start()]);
      const login = (server: OnDemandServer, ip: string) =>
        request(server.app)
          .post('/api/auth/login')
          .set('Origin', TEST_ORIGIN)
          .set('X-Forwarded-For', ip)
          .send({ email: 'nobody@example.com', password: 'wrong password' });
      for (let i = 0; i < 5; i++) {
        expect((await login(first, '203.0.113.7')).status).toBe(401);
        expect((await login(second, '203.0.113.7')).status).toBe(401);
      }
      expect((await login(first, '203.0.113.7')).status).toBe(429);
      expect((await login(second, '203.0.113.7')).status).toBe(429);
      expect((await login(second, '198.51.100.8')).status).toBe(401);
    });

    it('starting another copy fails only scans too old to still be running', async () => {
      const scans = mongo.db.collection(SCANS_COLLECTION);
      const running = (minutesAgo: number) => ({
        userId: user.user._id,
        scanStatus: 'running',
        startedAt: new Date(Date.now() - minutesAgo * 60_000),
      });
      const recent = (await scans.insertOne(running(1))).insertedId;
      const dead = (await scans.insertOne(running(11))).insertedId;
      await start();
      expect((await scans.findOne({ _id: recent }))?.scanStatus).toBe('running');
      expect((await scans.findOne({ _id: dead }))?.scanStatus).toBe('failed');
    });
  },
);
