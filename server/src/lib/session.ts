import type { CookieOptions } from 'express';
import { jwtVerify, SignJWT } from 'jose';
import { ObjectId } from 'mongodb';

/**
 * Login sessions: a signed JWT stored in an httpOnly cookie.
 *
 * - The token is signed with HS256 using the validated `JWT_SECRET` bytes. Only HS256 is
 *   accepted when verifying, so tokens with another algorithm (including "none") are rejected.
 * - It carries only the user id (`sub`) plus issued-at and expiry times. No email or other
 *   personal data, because a JWT is readable by anyone who has it.
 * - It lives in a cookie that page scripts can't read (HttpOnly), that is only sent over
 *   HTTPS (Secure), and that other sites' forms and links mostly can't send along
 *   (SameSite=Lax; the Origin check in Step 4 covers the rest).
 */

export const SESSION_COOKIE = 'seo_session';
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days = 604800

export interface SessionConfig {
  /** HMAC key: the decoded JWT_SECRET bytes from loadServerEnv(). */
  key: Uint8Array;
  /**
   * Whether the cookie gets the Secure flag (sent over HTTPS only). True everywhere except
   * local development over plain http, where browsers like Safari would otherwise drop it.
   */
  secureCookies: boolean;
}

/** True unless running locally in development: production and tests use Secure cookies. */
export function shouldUseSecureCookies(nodeEnv: 'development' | 'test' | 'production'): boolean {
  return nodeEnv !== 'development';
}

/** Signs a session token for a user. `now` is injectable so tests can make expired tokens. */
export function createSessionToken(
  userId: ObjectId,
  key: Uint8Array,
  now: Date = new Date(),
): Promise<string> {
  const issuedAt = Math.floor(now.getTime() / 1000);
  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(userId.toHexString())
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + SESSION_TTL_SECONDS)
    .sign(key);
}

/**
 * Returns the user id from a valid token, or null for anything else: a bad signature,
 * expiry, the wrong algorithm, a malformed token or a subject that isn't a user id.
 * Never throws, so a bad cookie can only ever mean "not logged in".
 */
export async function verifySessionToken(token: string, key: Uint8Array): Promise<ObjectId | null> {
  try {
    const { payload } = await jwtVerify(token, key, { algorithms: ['HS256'] });
    return typeof payload.sub === 'string' && /^[0-9a-f]{24}$/.test(payload.sub)
      ? new ObjectId(payload.sub)
      : null;
  } catch {
    return null;
  }
}

/** Attributes for the session cookie: HttpOnly; [Secure;] SameSite=Lax; Path=/; Max-Age=604800. */
export function sessionCookieOptions(secure: boolean): CookieOptions {
  return {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_TTL_SECONDS * 1000, // Express takes milliseconds
  };
}

/** The same attributes without the lifetime, for clearing the cookie on logout. */
export function clearSessionCookieOptions(secure: boolean): CookieOptions {
  return { httpOnly: true, secure, sameSite: 'lax', path: '/' };
}
