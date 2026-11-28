import type { RequestHandler, Response } from 'express';
import { AppError } from '../lib/errors.js';
import { SESSION_COOKIE, verifySessionToken } from '../lib/session.js';
import type { Owner } from '../models/scanRepository.js';
import type { PublicUser, UserRepository } from '../models/userRepository.js';

/**
 * Lets a request through only with a valid session:
 * 1. the `seo_session` cookie holds a JWT with a valid HS256 signature that hasn't expired, and
 * 2. the user it names still exists.
 *
 * On success, only the public user (no password hash) is attached, at `res.locals.user`.
 * Anything else (no cookie, a tampered, expired or foreign token, a deleted user) gets the
 * same 401 UNAUTHENTICATED, so a client can't tell why a session was rejected.
 */

const UNAUTHENTICATED_MESSAGE = 'Authentication required';

export function createRequireAuth({
  users,
  key,
}: {
  users: Pick<UserRepository, 'findById'>;
  key: Uint8Array;
}): RequestHandler {
  return async (req, res, next) => {
    const token: unknown = (req.cookies as Record<string, unknown> | undefined)?.[SESSION_COOKIE];
    const userId = typeof token === 'string' ? await verifySessionToken(token, key) : null;
    const user = userId ? await users.findById(userId) : null;
    if (!user) throw new AppError('UNAUTHENTICATED', UNAUTHENTICATED_MESSAGE);

    res.locals.user = user;
    next();
  };
}

/** The logged-in user. Only valid on routes behind requireAuth. */
export function authenticatedUser(res: Response): PublicUser {
  const user = res.locals.user as PublicUser | undefined;
  // Reaching a protected handler without a user means a route is missing requireAuth:
  // fail closed instead of continuing without an owner.
  if (!user) throw new AppError('UNAUTHENTICATED', UNAUTHENTICATED_MESSAGE);
  return user;
}

/** The owner for repository calls: always the logged-in user. */
export function authenticatedOwner(res: Response): Owner {
  return { userId: authenticatedUser(res)._id };
}
