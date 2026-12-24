import { randomBytes } from 'node:crypto';
import { ObjectId, type Db } from 'mongodb';
import { createSessionToken, SESSION_COOKIE, type SessionConfig } from '../../src/lib/session.js';
import type { RateLimitConfig } from '../../src/middleware/rateLimit.js';
import type { Owner } from '../../src/models/scanRepository.js';
import { createUserRepository, type PublicUser } from '../../src/models/userRepository.js';

/** A random signing key for tests only (never a real JWT_SECRET). */
export const TEST_SESSION: SessionConfig = {
  key: new Uint8Array(randomBytes(32)),
  secureCookies: true,
};

/** The one browser origin the test apps allow (like APP_ORIGINS in development). */
export const TEST_ORIGIN = 'http://localhost:5173';

/**
 * Rate limits so high they never trigger, for tests that aren't about rate limiting.
 * The rate-limit tests use the real production limits instead.
 */
export const NO_RATE_LIMITS: RateLimitConfig = {
  authAttempts: 1_000_000,
  authWindowMs: 60_000,
  scanCreations: 1_000_000,
  scanWindowMs: 60_000,
  comparisons: 1_000_000,
};

/** A stand-in owner for tests that work below the HTTP layer. */
export const testOwner = (): Owner => ({ userId: new ObjectId() });

export interface TestUser {
  user: PublicUser;
  owner: Owner;
  /** Value for a `Cookie` request header carrying a valid session. */
  cookie: string;
}

/**
 * Creates a user directly in the database (no bcrypt work, so tests stay fast) and signs a
 * session for them with the test key.
 */
export async function createTestUser(
  db: Db,
  session: SessionConfig = TEST_SESSION,
): Promise<TestUser> {
  const doc = await createUserRepository(db).insertUser({
    email: `user-${new ObjectId().toHexString()}@example.com`,
    passwordHash: '$2b$04$not-a-real-hash-used-only-by-tests-xxxxxxxxxxxxxxxxxxxxx',
  });
  const token = await createSessionToken(doc._id, session.key);
  return {
    user: { _id: doc._id, email: doc.email, createdAt: doc.createdAt },
    owner: { userId: doc._id },
    cookie: `${SESSION_COOKIE}=${token}`,
  };
}
