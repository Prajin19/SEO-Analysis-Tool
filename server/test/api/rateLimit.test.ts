import { ApiErrorSchema, type ScanResult } from '@seo/shared';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, type AppDeps } from '../../src/app.js';
import { ensureUserIndexes, SCANS_COLLECTION, USERS_COLLECTION } from '../../src/db/mongo.js';
import { DEFAULT_RATE_LIMITS } from '../../src/middleware/rateLimit.js';
import type { SafeHttpClient } from '../../src/net/safeHttp.js';
import { analyzePage } from '../../src/scanner/analyzePage.js';
import { createTestUser, TEST_ORIGIN, TEST_SESSION } from '../helpers/auth.js';
import {
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryMongo,
  type MemoryMongo,
} from '../helpers/memoryMongo.js';

const unusedHttp = {
  request: () => Promise.reject(new Error('not used')),
  close: () => Promise.resolve(),
  destroy: () => Promise.resolve(),
} as SafeHttpClient;

const RESULT: ScanResult = {
  ...analyzePage({
    html: '<html><head><title>t</title></head></html>',
    finalUrl: 'https://example.com/',
    fetchInfo: { status: 200, headers: {}, ttfbMs: 1, totalMs: 1, htmlBytes: 40, redirects: 0 },
  }),
  linkChecks: { checked: 0, ok: 0, broken: [], redirected: [], unverified: [] },
};

describe('rate limits (production values: 10 per 15 min per IP, 10 scans per hour per user)', () => {
  let mongo: MemoryMongo;

  beforeAll(async () => {
    mongo = await startMemoryMongo();
    await ensureUserIndexes(mongo.db);
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

  afterAll(() => mongo?.stop());

  beforeEach(async () => {
    await mongo.db.collection(USERS_COLLECTION).deleteMany({});
    await mongo.db.collection(SCANS_COLLECTION).deleteMany({});
  });

  // Each test gets a fresh app, so each starts with empty in-memory counters.
  const freshApp = (overrides: Partial<AppDeps> = {}): Express =>
    createApp({
      enqueueRankCheck: null, // rank tracking is not part of these tests
      db: mongo.db,
      http: unusedHttp,
      session: TEST_SESSION,
      allowedOrigins: [TEST_ORIGIN],
      bcryptCost: 4,
      scan: () => Promise.resolve(RESULT),
      ...overrides, // the real DEFAULT_RATE_LIMITS apply unless a test overrides them
    });

  const expect429 = (res: request.Response, maxRetryAfterSeconds: number) => {
    expect(res.status).toBe(429);
    expect(ApiErrorSchema.parse(res.body).error.code).toBe('RATE_LIMITED');
    const retryAfter = Number(res.headers['retry-after']);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(maxRetryAfterSeconds);
    expect(res.headers['ratelimit-policy']).toBeDefined(); // standard RateLimit headers
  };

  it('uses the approved production limits by default', () => {
    expect(DEFAULT_RATE_LIMITS).toEqual({
      authAttempts: 10,
      authWindowMs: 15 * 60 * 1000,
      scanCreations: 10,
      scanWindowMs: 60 * 60 * 1000,
      comparisons: 5,
    });
  });

  describe('login and register: 10 attempts per 15 minutes per IP', () => {
    const attempt = (app: Express, path: 'login' | 'register', forwardedFor?: string) => {
      let req = request(app).post(`/api/auth/${path}`).set('Origin', TEST_ORIGIN);
      if (forwardedFor) req = req.set('X-Forwarded-For', forwardedFor);
      return req.send({ email: `u${Math.random()}@example.com`, password: 'correct horse' });
    };

    it('allows 10 attempts, then answers 429 with Retry-After (≤ 15 minutes)', async () => {
      const app = freshApp();
      for (let i = 0; i < 10; i++) expect((await attempt(app, 'login')).status).toBe(401);
      expect429(await attempt(app, 'login'), 15 * 60);
    });

    it('counts login and register together, successful or not', async () => {
      const app = freshApp();
      for (let i = 0; i < 5; i++) expect((await attempt(app, 'register')).status).toBe(201);
      for (let i = 0; i < 5; i++) expect((await attempt(app, 'login')).status).toBe(401);
      expect429(await attempt(app, 'register'), 15 * 60);
      expect429(await attempt(app, 'login'), 15 * 60);
    });

    it('does not limit logout, /me, health or reading scans', async () => {
      const app = freshApp();
      for (let i = 0; i < 11; i++) await attempt(app, 'login');
      const ann = await createTestUser(mongo.db);
      for (let i = 0; i < 15; i++) {
        expect(
          (await request(app).post('/api/auth/logout').set('Origin', TEST_ORIGIN)).status,
        ).toBe(204);
        expect((await request(app).get('/api/auth/me').set('Cookie', ann.cookie)).status).toBe(200);
        expect((await request(app).get('/api/health')).status).toBe(200);
        expect((await request(app).get('/api/scans').set('Cookie', ann.cookie)).status).toBe(200);
      }
    });

    describe('client IP and TRUST_PROXY', () => {
      // With TRUST_PROXY=0 the limiter warns once that X-Forwarded-For looks unexpected;
      // that warning is what it should do, so silence it here.
      let warn: ReturnType<typeof vi.spyOn>;
      beforeEach(() => {
        warn = vi.spyOn(console, 'error').mockImplementation(() => {});
      });
      afterEach(() => warn.mockRestore());

      it('with TRUST_PROXY=0, a client cannot reset its count by faking X-Forwarded-For', async () => {
        const app = freshApp({ trustProxy: 0 });
        for (let i = 0; i < 10; i++) await attempt(app, 'login', `203.0.113.${i}`);
        expect429(await attempt(app, 'login', '198.51.100.99'), 15 * 60);
      });

      it('with TRUST_PROXY=1, each client IP reported by the proxy has its own count', async () => {
        const app = freshApp({ trustProxy: 1 });
        for (let i = 0; i < 10; i++) await attempt(app, 'login', '203.0.113.7');
        expect429(await attempt(app, 'login', '203.0.113.7'), 15 * 60);
        expect((await attempt(app, 'login', '198.51.100.8')).status).toBe(401); // another client
      });
    });
  });

  describe('scan creation: 10 per hour per logged-in user', () => {
    const createScan = (app: Express, cookie?: string) => {
      let req = request(app).post('/api/scans').set('Origin', TEST_ORIGIN);
      if (cookie) req = req.set('Cookie', cookie);
      return req.send({ url: 'https://example.com/' });
    };

    it('allows 10 scans, then 429 with Retry-After (≤ 1 hour), and stores no 11th scan', async () => {
      const app = freshApp();
      const ann = await createTestUser(mongo.db);
      for (let i = 0; i < 10; i++) expect((await createScan(app, ann.cookie)).status).toBe(201);
      expect429(await createScan(app, ann.cookie), 60 * 60);
      expect(await mongo.db.collection(SCANS_COLLECTION).countDocuments()).toBe(10);
    });

    it('limits per user, not per IP: another user on the same IP can still scan', async () => {
      const app = freshApp();
      const ann = await createTestUser(mongo.db);
      const bob = await createTestUser(mongo.db);
      for (let i = 0; i < 10; i++) await createScan(app, ann.cookie);
      expect429(await createScan(app, ann.cookie), 60 * 60);
      expect((await createScan(app, bob.cookie)).status).toBe(201);
    });

    it("does not count requests without a session, so they cannot use up anyone's allowance", async () => {
      const app = freshApp();
      for (let i = 0; i < 15; i++) expect((await createScan(app)).status).toBe(401);
      const ann = await createTestUser(mongo.db);
      for (let i = 0; i < 10; i++) expect((await createScan(app, ann.cookie)).status).toBe(201);
    });

    it('does not limit listing or reading scans', async () => {
      const app = freshApp();
      const ann = await createTestUser(mongo.db);
      for (let i = 0; i < 11; i++) await createScan(app, ann.cookie);
      for (let i = 0; i < 15; i++) {
        expect((await request(app).get('/api/scans').set('Cookie', ann.cookie)).status).toBe(200);
      }
    });
  });
});
