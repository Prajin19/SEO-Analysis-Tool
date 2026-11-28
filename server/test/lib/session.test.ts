import { randomBytes } from 'node:crypto';
import { SignJWT } from 'jose';
import { ObjectId } from 'mongodb';
import { describe, expect, it } from 'vitest';
import {
  clearSessionCookieOptions,
  createSessionToken,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  sessionCookieOptions,
  shouldUseSecureCookies,
  verifySessionToken,
} from '../../src/lib/session.js';

const KEY = new Uint8Array(randomBytes(32));
const b64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('session tokens', () => {
  it('round-trips: a token for a user verifies to that user id', async () => {
    const id = new ObjectId();
    expect((await verifySessionToken(await createSessionToken(id, KEY), KEY))?.equals(id)).toBe(
      true,
    );
  });

  it('carries only the subject and times, and uses HS256 with a 7-day lifetime', async () => {
    const token = await createSessionToken(new ObjectId(), KEY, new Date('2026-11-28T10:00:00Z'));
    const [header, payload] = token
      .split('.')
      .slice(0, 2) // header and payload are JSON; the third part is the binary signature
      .map(
        (part) => JSON.parse(Buffer.from(part, 'base64url').toString()) as Record<string, unknown>,
      );
    expect(header).toEqual({ alg: 'HS256', typ: 'JWT' });
    expect(Object.keys(payload ?? {}).sort()).toEqual(['exp', 'iat', 'sub']);
    expect(Number(payload?.exp) - Number(payload?.iat)).toBe(SESSION_TTL_SECONDS);
    expect(SESSION_TTL_SECONDS).toBe(604800);
  });

  it('rejects an expired token', async () => {
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    expect(
      await verifySessionToken(await createSessionToken(new ObjectId(), KEY, eightDaysAgo), KEY),
    ).toBeNull();
  });

  it('rejects a token signed with a different key', async () => {
    const otherKey = new Uint8Array(randomBytes(32));
    expect(
      await verifySessionToken(await createSessionToken(new ObjectId(), otherKey), KEY),
    ).toBeNull();
  });

  it('rejects a token whose payload was changed (signature no longer matches)', async () => {
    const [header, , signature] = (await createSessionToken(new ObjectId(), KEY)).split('.');
    const forged = `${header}.${b64url({ sub: new ObjectId().toHexString(), exp: 9999999999 })}.${signature}`;
    expect(await verifySessionToken(forged, KEY)).toBeNull();
  });

  it('rejects an unsigned token (alg "none")', async () => {
    const unsigned = `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url({ sub: new ObjectId().toHexString(), exp: 9999999999 })}.`;
    expect(await verifySessionToken(unsigned, KEY)).toBeNull();
  });

  it('rejects a token signed with another algorithm, even with the right key', async () => {
    const hs512 = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS512' })
      .setSubject(new ObjectId().toHexString())
      .setExpirationTime('1h')
      .sign(KEY);
    expect(await verifySessionToken(hs512, KEY)).toBeNull();
  });

  it('rejects a valid signature whose subject is not a user id', async () => {
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('admin')
      .setExpirationTime('1h')
      .sign(KEY);
    expect(await verifySessionToken(token, KEY)).toBeNull();
  });

  it.each(['', 'garbage', 'a.b.c', '...'])('returns null (never throws) for %j', async (token) => {
    expect(await verifySessionToken(token, KEY)).toBeNull();
  });
});

describe('session cookie settings', () => {
  it('uses the approved name and attributes', () => {
    expect(SESSION_COOKIE).toBe('seo_session');
    expect(sessionCookieOptions(true)).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 604_800_000,
    });
    expect(clearSessionCookieOptions(true)).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
    });
  });

  it.each([
    ['production', true],
    ['test', true],
    ['development', false],
  ] as const)('Secure flag in %s: %s', (env, secure) => {
    expect(shouldUseSecureCookies(env)).toBe(secure);
  });
});
