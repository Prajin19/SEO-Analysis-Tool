import { ApiErrorSchema } from '@seo/shared';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { ensureUserIndexes, USERS_COLLECTION } from '../../src/db/mongo.js';
import { SESSION_COOKIE } from '../../src/lib/session.js';
import type { SafeHttpClient } from '../../src/net/safeHttp.js';
import { createTestUser, NO_RATE_LIMITS, TEST_ORIGIN, TEST_SESSION } from '../helpers/auth.js';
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

const EVIL = 'https://evil.example';
const LOGIN_BODY = { email: 'nobody@example.com', password: 'whatever1' };

describe('CSRF protection (Origin check + JSON-only bodies)', () => {
  let mongo: MemoryMongo;
  let app: Express;

  beforeAll(async () => {
    mongo = await startMemoryMongo();
    await ensureUserIndexes(mongo.db);
    app = createApp({
      enqueueRankCheck: null, // rank tracking is not part of these tests
      db: mongo.db,
      http: unusedHttp,
      session: TEST_SESSION,
      allowedOrigins: [TEST_ORIGIN, 'https://app.example.com'],
      rateLimits: NO_RATE_LIMITS,
      bcryptCost: 4,
    });
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

  afterAll(() => mongo?.stop());

  beforeEach(async () => {
    await mongo.db.collection(USERS_COLLECTION).deleteMany({});
  });

  const expectCode = (res: request.Response, status: number, code: string) => {
    expect(res.status).toBe(status);
    expect(ApiErrorSchema.parse(res.body).error.code).toBe(code);
  };
  /** A login attempt for an unknown user: 401 means it got past CSRF, 403 that CSRF stopped it. */
  const login = (headers: Record<string, string>) => {
    let req = request(app).post('/api/auth/login');
    for (const [name, value] of Object.entries(headers)) req = req.set(name, value);
    return req.send(LOGIN_BODY);
  };

  describe('Origin header', () => {
    it.each([TEST_ORIGIN, 'https://app.example.com'])(
      'accepts the allowed origin %s',
      async (origin) => {
        expectCode(await login({ Origin: origin }), 401, 'INVALID_CREDENTIALS');
      },
    );

    it.each([
      [EVIL, 'another site'],
      ['http://localhost:5174', 'another port'],
      ['https://localhost:5173', 'another scheme'],
      ['http://localhost:5173/', 'trailing slash (not an exact match)'],
      ['HTTP://LOCALHOST:5173', 'different case (not an exact match)'],
      ['http://localhost:5173.evil.example', 'allowed origin as a prefix'],
      ['https://evil.app.example.com', 'a subdomain of an allowed host'],
      ['null', 'the "null" origin (sandboxed pages, file://)'],
      ['', 'an empty Origin header'],
    ])('rejects %j (%s) with 403 CSRF_ORIGIN', async (origin, _reason) => {
      expectCode(await login({ Origin: origin }), 403, 'CSRF_ORIGIN');
    });

    it('rejects an invalid Origin even when Referer is valid (no fallback)', async () => {
      expectCode(
        await login({ Origin: EVIL, Referer: `${TEST_ORIGIN}/login` }),
        403,
        'CSRF_ORIGIN',
      );
    });
  });

  describe('Referer fallback (only when Origin is absent)', () => {
    it('accepts a Referer from an allowed origin, whatever its path', async () => {
      expectCode(
        await login({ Referer: `${TEST_ORIGIN}/account/login?x=1#top` }),
        401,
        'INVALID_CREDENTIALS',
      );
    });

    it.each([
      [`${EVIL}/page`, 'another site'],
      ['not a url', 'an unparseable Referer'],
      ['ftp://localhost:5173/x', 'a non-http scheme'],
    ])('rejects a Referer of %j (%s)', async (referer, _reason) => {
      expectCode(await login({ Referer: referer }), 403, 'CSRF_ORIGIN');
    });

    it('rejects a request with neither Origin nor Referer', async () => {
      expectCode(await login({}), 403, 'CSRF_ORIGIN');
    });
  });

  describe('JSON-only bodies', () => {
    it.each([
      ['text/plain', 'email=a@example.com'],
      ['application/x-www-form-urlencoded', 'email=a%40example.com&password=x'],
      ['multipart/form-data; boundary=x', '--x\r\n\r\nvalue\r\n--x--'],
    ])('rejects a %s body with 415 UNSUPPORTED_MEDIA_TYPE', async (type, body) => {
      const res = await request(app)
        .post('/api/auth/login')
        .set('Origin', TEST_ORIGIN)
        .set('Content-Type', type)
        .send(body);
      expectCode(res, 415, 'UNSUPPORTED_MEDIA_TYPE');
    });

    it('accepts application/json with a charset parameter', async () => {
      const res = await request(app)
        .post('/api/auth/login')
        .set('Origin', TEST_ORIGIN)
        .set('Content-Type', 'application/json; charset=utf-8')
        .send(JSON.stringify(LOGIN_BODY));
      expectCode(res, 401, 'INVALID_CREDENTIALS');
    });

    it('checks the origin first, before looking at the body', async () => {
      const textFromEvil = await request(app)
        .post('/api/auth/login')
        .set('Origin', EVIL)
        .set('Content-Type', 'text/plain')
        .send('x');
      expectCode(textFromEvil, 403, 'CSRF_ORIGIN');

      const brokenJsonFromEvil = await request(app)
        .post('/api/auth/login')
        .set('Origin', EVIL)
        .set('Content-Type', 'application/json')
        .send('{"email": ');
      expectCode(brokenJsonFromEvil, 403, 'CSRF_ORIGIN'); // never even parsed
    });
  });

  describe('body-less logout', () => {
    it('succeeds with an allowed Origin and no body', async () => {
      const res = await request(app).post('/api/auth/logout').set('Origin', TEST_ORIGIN);
      expect(res.status).toBe(204);
    });

    it('succeeds with Content-Length: 0 and no Content-Type (what browsers send)', async () => {
      const res = await request(app)
        .post('/api/auth/logout')
        .set('Origin', TEST_ORIGIN)
        .set('Content-Length', '0');
      expect(res.status).toBe(204);
    });

    it('still requires an allowed origin, and then does not touch the cookie', async () => {
      const ann = await createTestUser(mongo.db);
      const res = await request(app)
        .post('/api/auth/logout')
        .set('Origin', EVIL)
        .set('Cookie', ann.cookie);
      expectCode(res, 403, 'CSRF_ORIGIN');
      const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
      expect(cookies.some((c) => c.startsWith(`${SESSION_COOKIE}=`))).toBe(false);
    });

    it('rejects a body-less logout with neither Origin nor Referer', async () => {
      expectCode(await request(app).post('/api/auth/logout'), 403, 'CSRF_ORIGIN');
    });
  });

  describe('coverage', () => {
    it('protects every state-changing route, including scan creation and register', async () => {
      const ann = await createTestUser(mongo.db);
      expectCode(
        await request(app)
          .post('/api/scans')
          .set('Origin', EVIL)
          .set('Cookie', ann.cookie)
          .send({ url: 'https://example.com/' }),
        403,
        'CSRF_ORIGIN',
      );
      expectCode(
        await request(app)
          .post('/api/auth/register')
          .set('Origin', EVIL)
          .send({ email: 'new@example.com', password: 'correct horse' }),
        403,
        'CSRF_ORIGIN',
      );
      expect(
        await mongo.db.collection(USERS_COLLECTION).countDocuments({ email: 'new@example.com' }),
      ).toBe(0);
      for (const method of ['put', 'patch', 'delete'] as const) {
        expectCode(
          await request(app)[method]('/api/scans/x').set('Origin', EVIL),
          403,
          'CSRF_ORIGIN',
        );
      }
    });

    it('leaves read-only requests alone (no Origin needed)', async () => {
      expect((await request(app).get('/api/health')).status).toBe(200);
      expectCode(await request(app).get('/api/auth/me'), 401, 'UNAUTHENTICATED');
      const ann = await createTestUser(mongo.db);
      expect((await request(app).get('/api/scans').set('Cookie', ann.cookie)).status).toBe(200);
    });
  });
});
