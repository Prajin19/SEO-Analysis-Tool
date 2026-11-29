import { randomBytes } from 'node:crypto';
import {
  ApiErrorSchema,
  AuthResponseSchema,
  ScanListResponseSchema,
  ScanSchema,
  type ScanResult,
} from '@seo/shared';
import type { Express } from 'express';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { ensureUserIndexes, SCANS_COLLECTION, USERS_COLLECTION } from '../../src/db/mongo.js';
import { createSessionToken, SESSION_COOKIE } from '../../src/lib/session.js';
import type { SafeHttpClient } from '../../src/net/safeHttp.js';
import { analyzePage } from '../../src/scanner/analyzePage.js';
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

/** A real, schema-valid scan result, so scan responses validate without network access. */
const RESULT: ScanResult = {
  ...analyzePage({
    html: '<html lang="en"><head><title>Owned page</title></head><body></body></html>',
    finalUrl: 'https://example.com/',
    fetchInfo: { status: 200, headers: {}, ttfbMs: 1, totalMs: 2, htmlBytes: 70, redirects: 0 },
  }),
  linkChecks: { checked: 0, ok: 0, broken: [], redirected: [], unverified: [] },
};

const PASSWORD = 'correct horse battery';

/** The `seo_session=...` part of a response's Set-Cookie header (for the next request). */
function sessionCookieFrom(res: request.Response): { pair: string; header: string } {
  const header = ([] as string[])
    .concat(res.headers['set-cookie'] ?? [])
    .find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  if (!header) throw new Error('no session cookie set');
  return { pair: header.split(';')[0] as string, header };
}

describe('authentication API (in-memory MongoDB)', () => {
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
      allowedOrigins: [TEST_ORIGIN],
      rateLimits: NO_RATE_LIMITS,
      bcryptCost: 4, // fast in tests; production uses 12
      scan: () => Promise.resolve(RESULT),
    });
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

  afterAll(() => mongo?.stop());

  beforeEach(async () => {
    await mongo.db.collection(USERS_COLLECTION).deleteMany({});
    await mongo.db.collection(SCANS_COLLECTION).deleteMany({});
  });

  const register = (email = 'ann@example.com', password = PASSWORD) =>
    request(app).post('/api/auth/register').set('Origin', TEST_ORIGIN).send({ email, password });
  const login = (email = 'ann@example.com', password = PASSWORD) =>
    request(app).post('/api/auth/login').set('Origin', TEST_ORIGIN).send({ email, password });
  const expectError = (res: request.Response, status: number, code: string) => {
    expect(res.status).toBe(status);
    expect(ApiErrorSchema.parse(res.body).error.code).toBe(code);
  };

  describe('POST /api/auth/register', () => {
    it('creates the account: 201 { user } and a session cookie, never the hash or the token', async () => {
      const res = await register('  Ann@Example.COM ');
      expect(res.status).toBe(201);
      const { user } = AuthResponseSchema.parse(res.body);
      expect(user.email).toBe('ann@example.com');
      expect(Object.keys(res.body.user as object).sort()).toEqual(['createdAt', 'email', 'id']);

      const { pair } = sessionCookieFrom(res);
      const token = pair.slice(`${SESSION_COOKIE}=`.length);
      const body = JSON.stringify(res.body);
      expect(body).not.toContain(token); // the token is only in the cookie
      expect(body).not.toContain('$2'); // no bcrypt hash
      expect(body).not.toContain(PASSWORD);
    });

    it('sets the cookie with HttpOnly, Secure, SameSite=Lax, Path=/ and Max-Age=604800', async () => {
      const { header } = sessionCookieFrom(await register());
      const attributes = header.split(';').map((a) => a.trim());
      expect(attributes).toEqual(
        expect.arrayContaining(['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=604800']),
      );
    });

    it('leaves out Secure when secure cookies are off (local http development)', async () => {
      const devApp = createApp({
        enqueueRankCheck: null, // rank tracking is not part of these tests
        db: mongo.db,
        http: unusedHttp,
        session: { ...TEST_SESSION, secureCookies: false },
        allowedOrigins: [TEST_ORIGIN],
        bcryptCost: 4,
      });
      const res = await request(devApp)
        .post('/api/auth/register')
        .set('Origin', TEST_ORIGIN)
        .send({ email: 'dev@example.com', password: PASSWORD });
      const attributes = sessionCookieFrom(res)
        .header.split(';')
        .map((a) => a.trim());
      expect(attributes).toContain('HttpOnly');
      expect(attributes).not.toContain('Secure');
    });

    it('returns 409 EMAIL_TAKEN for an existing email, ignoring case', async () => {
      await register('ann@example.com');
      expectError(await register('ANN@example.com', 'another password'), 409, 'EMAIL_TAKEN');
    });

    it.each([
      [{ email: 'ann@example.com', password: 'short' }, 'password under 8 bytes'],
      [{ email: 'ann@example.com', password: 'é'.repeat(37) }, 'password over 72 bytes'],
      [{ email: 'nope', password: PASSWORD }, 'invalid email'],
      [{}, 'empty body'],
    ])('returns 400 VALIDATION_ERROR for %j (%s) and creates no account', async (body, _reason) => {
      expectError(
        await request(app).post('/api/auth/register').set('Origin', TEST_ORIGIN).send(body),
        400,
        'VALIDATION_ERROR',
      );
      expect(await mongo.db.collection(USERS_COLLECTION).countDocuments()).toBe(0);
    });
  });

  describe('POST /api/auth/login', () => {
    beforeEach(async () => {
      await register();
    });

    it('logs in: 200 { user } and a fresh session cookie', async () => {
      const res = await login('ANN@example.com');
      expect(res.status).toBe(200);
      expect(AuthResponseSchema.parse(res.body).user.email).toBe('ann@example.com');
      expect(sessionCookieFrom(res).header).toContain('HttpOnly');
    });

    it('returns the same 401 INVALID_CREDENTIALS for a wrong password and an unknown email', async () => {
      const wrongPassword = await login('ann@example.com', 'wrong password');
      const unknownEmail = await login('nobody@example.com', PASSWORD);
      expectError(wrongPassword, 401, 'INVALID_CREDENTIALS');
      expectError(unknownEmail, 401, 'INVALID_CREDENTIALS');
      expect(unknownEmail.body).toEqual(wrongPassword.body);
      expect(wrongPassword.headers['set-cookie']).toBeUndefined();
      expect(unknownEmail.headers['set-cookie']).toBeUndefined();
    });

    it('returns 400 VALIDATION_ERROR for a password over 72 bytes', async () => {
      expectError(await login('ann@example.com', 'é'.repeat(37)), 400, 'VALIDATION_ERROR');
    });
  });

  describe('GET /api/auth/me and requireAuth', () => {
    it('returns the logged-in user (without the hash) for a valid session', async () => {
      const { pair } = sessionCookieFrom(await register());
      const res = await request(app).get('/api/auth/me').set('Cookie', pair);
      expect(res.status).toBe(200);
      expect(AuthResponseSchema.parse(res.body).user.email).toBe('ann@example.com');
      expect(JSON.stringify(res.body)).not.toContain('passwordHash');
    });

    const otherKey = new Uint8Array(randomBytes(32));
    const badSessions: [string, () => Promise<string | null>][] = [
      ['no cookie', () => Promise.resolve(null)],
      ['an empty cookie', () => Promise.resolve(`${SESSION_COOKIE}=`)],
      ['a garbage token', () => Promise.resolve(`${SESSION_COOKIE}=not-a-jwt`)],
      [
        'a token signed with another key',
        async () => `${SESSION_COOKIE}=${await createSessionToken(new ObjectId(), otherKey)}`,
      ],
      [
        'an expired token',
        async () =>
          `${SESSION_COOKIE}=${await createSessionToken(
            new ObjectId(),
            TEST_SESSION.key,
            new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
          )}`,
      ],
      [
        'a valid token for a user that does not exist',
        async () =>
          `${SESSION_COOKIE}=${await createSessionToken(new ObjectId(), TEST_SESSION.key)}`,
      ],
      [
        'a token in a cookie with another name',
        async () => `session=${await createSessionToken(new ObjectId(), TEST_SESSION.key)}`,
      ],
    ];

    it.each(badSessions)('returns 401 UNAUTHENTICATED for %s', async (_label, makeCookie) => {
      const cookie = await makeCookie();
      const req = request(app).get('/api/auth/me');
      expectError(cookie ? await req.set('Cookie', cookie) : await req, 401, 'UNAUTHENTICATED');
    });

    it('rejects the session of a user who has been deleted', async () => {
      const ann = await createTestUser(mongo.db);
      expect((await request(app).get('/api/auth/me').set('Cookie', ann.cookie)).status).toBe(200);

      await mongo.db.collection(USERS_COLLECTION).deleteOne({ _id: ann.user._id });
      expectError(
        await request(app).get('/api/auth/me').set('Cookie', ann.cookie),
        401,
        'UNAUTHENTICATED',
      );
      expectError(
        await request(app).get('/api/scans').set('Cookie', ann.cookie),
        401,
        'UNAUTHENTICATED',
      );
    });

    it('gives every rejection the same response, so a client cannot tell why', async () => {
      const bodies = await Promise.all(
        badSessions.map(async ([, makeCookie]) => {
          const cookie = await makeCookie();
          const req = request(app).get('/api/auth/me');
          return (cookie ? await req.set('Cookie', cookie) : await req).body as unknown;
        }),
      );
      for (const body of bodies) expect(body).toEqual(bodies[0]);
    });
  });

  describe('POST /api/auth/logout', () => {
    it('returns 204 and clears the session cookie', async () => {
      const { pair } = sessionCookieFrom(await register());
      const res = await request(app)
        .post('/api/auth/logout')
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', pair);
      expect(res.status).toBe(204);
      const cleared = sessionCookieFrom(res).header;
      expect(cleared).toMatch(new RegExp(`^${SESSION_COOKIE}=;`));
      expect(cleared).toContain('Expires=Thu, 01 Jan 1970');
      expect(cleared).toContain('HttpOnly');
      expect(cleared).toContain('Path=/');
    });

    it('works without a session too (logging out twice is harmless)', async () => {
      expect((await request(app).post('/api/auth/logout').set('Origin', TEST_ORIGIN)).status).toBe(
        204,
      );
    });
  });

  describe('scans belong to the logged-in user', () => {
    const createScan = (cookie: string) =>
      request(app)
        .post('/api/scans')
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', cookie)
        .send({ url: 'https://example.com/' });

    it.each([
      ['post', '/api/scans'],
      ['get', '/api/scans'],
      ['get', `/api/scans/${new ObjectId().toHexString()}`],
    ] as const)('%s %s without a session returns 401 and does nothing', async (method, path) => {
      const req = request(app)[method](path).set('Origin', TEST_ORIGIN);
      expectError(
        method === 'post' ? await req.send({ url: 'https://example.com/' }) : await req,
        401,
        'UNAUTHENTICATED',
      );
      expect(await mongo.db.collection(SCANS_COLLECTION).countDocuments()).toBe(0);
    });

    it('stores new scans with the logged-in user as owner', async () => {
      const ann = await createTestUser(mongo.db);
      const scan = ScanSchema.parse((await createScan(ann.cookie)).body);
      const stored = await mongo.db
        .collection(SCANS_COLLECTION)
        .findOne({ _id: new ObjectId(scan.id) });
      expect(stored?.userId).toEqual(ann.user._id);
    });

    it("keeps each user's scans private: other users get 404 and never see them listed", async () => {
      const ann = await createTestUser(mongo.db);
      const bob = await createTestUser(mongo.db);
      const annScan = ScanSchema.parse((await createScan(ann.cookie)).body);
      await createScan(ann.cookie);
      const bobScan = ScanSchema.parse((await createScan(bob.cookie)).body);

      const annList = ScanListResponseSchema.parse(
        (await request(app).get('/api/scans').set('Cookie', ann.cookie)).body,
      );
      const bobList = ScanListResponseSchema.parse(
        (await request(app).get('/api/scans').set('Cookie', bob.cookie)).body,
      );
      expect(annList.items).toHaveLength(2);
      expect(bobList.items.map((s) => s.id)).toEqual([bobScan.id]);

      // Bob can't open Ann's scan, even knowing its exact id, and vice versa.
      expectError(
        await request(app).get(`/api/scans/${annScan.id}`).set('Cookie', bob.cookie),
        404,
        'NOT_FOUND',
      );
      expectError(
        await request(app).get(`/api/scans/${bobScan.id}`).set('Cookie', ann.cookie),
        404,
        'NOT_FOUND',
      );
      expect(
        (await request(app).get(`/api/scans/${annScan.id}`).set('Cookie', ann.cookie)).status,
      ).toBe(200);
    });

    it('never shows scans stored without an owner (from before authentication)', async () => {
      const ann = await createTestUser(mongo.db);
      const { insertedId } = await mongo.db.collection(SCANS_COLLECTION).insertOne({
        userId: null,
        url: 'https://legacy.example/',
        hostname: 'legacy.example',
        scanStatus: 'failed',
        scanError: { code: 'TIMEOUT', message: 't' },
        reportStatus: null,
        result: null,
        createdAt: new Date(),
        startedAt: new Date(),
        completedAt: new Date(),
      });
      expect((await request(app).get('/api/scans').set('Cookie', ann.cookie)).body.items).toEqual(
        [],
      );
      expectError(
        await request(app).get(`/api/scans/${insertedId.toHexString()}`).set('Cookie', ann.cookie),
        404,
        'NOT_FOUND',
      );
    });
  });

  it('keeps /api/health public', async () => {
    expect((await request(app).get('/api/health')).status).toBe(200);
  });
});
