import type { Request, RequestHandler } from 'express';
import { rateLimit, type Options, type Store } from 'express-rate-limit';
import { AppError } from '../lib/errors.js';
import { authenticatedUser } from './requireAuth.js';

/**
 * Rate limits. By default counts live in this process's memory: they reset when it restarts
 * and aren't shared. Where several processes serve the app (Vercel), pass a `RateLimitStore`
 * backed by Redis, so the limits hold across all of them.
 *
 * - **Login and register: 10 attempts per 15 minutes per client IP, shared by both
 *   endpoints.** Every attempt counts, successful or not. This slows down password guessing
 *   and mass account creation. The IP comes from `req.ip`, which only trusts
 *   `X-Forwarded-For` as far as TRUST_PROXY allows, so clients can't fake their IP to reset
 *   their count.
 * - **Scan creation: 10 per hour per logged-in user.** Keyed on the user id, not the IP, so
 *   users behind one shared IP don't block each other and one user can't escape the limit
 *   by changing IP. It runs after requireAuth, so requests without a session (401) never
 *   use up anyone's allowance.
 *
 * Over the limit → 429 RATE_LIMITED in the shared error shape, with a `Retry-After` header
 * (seconds) and the standard `RateLimit` headers.
 */

export interface RateLimitConfig {
  /** Login/register attempts allowed per IP per window. */
  authAttempts: number;
  authWindowMs: number;
  /** Scans a user may create per window. */
  scanCreations: number;
  scanWindowMs: number;
  /** Comparisons a user may make per scan window. Fewer: they visit other people's sites. */
  comparisons: number;
}

export const DEFAULT_RATE_LIMITS: RateLimitConfig = {
  authAttempts: 10,
  authWindowMs: 15 * 60 * 1000,
  scanCreations: 10,
  scanWindowMs: 60 * 60 * 1000,
  comparisons: 5,
};

/** Creates the shared store for one limiter; `name` keeps the limiters' counts apart. */
export type RateLimitStore = (name: string) => Store;

function limiter(
  limit: number,
  windowMs: number,
  store: Store | undefined,
  keyGenerator?: Options['keyGenerator'],
): RequestHandler {
  return rateLimit({
    limit,
    windowMs,
    standardHeaders: 'draft-8', // RateLimit-Policy / RateLimit
    legacyHeaders: false, // no X-RateLimit-*
    ...(store ? { store } : {}),
    ...(keyGenerator ? { keyGenerator } : {}),
    handler: (req, res, next) => {
      // Set by express-rate-limit before calling the handler (not in Express's own types).
      const resetTime = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit
        ?.resetTime;
      const retryAfter = resetTime
        ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000))
        : Math.ceil(windowMs / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      next(new AppError('RATE_LIMITED', 'Too many requests; please try again later'));
    },
  });
}

/** One shared limiter for both login and register (per client IP). */
export function createAuthRateLimit(
  config: RateLimitConfig,
  store?: RateLimitStore,
): RequestHandler {
  return limiter(config.authAttempts, config.authWindowMs, store?.('auth'));
}

/**
 * Creation limiter (per logged-in user), used for scans, keywords and linking pages (which starts a
 * scan) and comparisons, each with its own counter.
 * Must be mounted after requireAuth.
 */
export function createCreationRateLimit(
  name: 'scans' | 'keywords' | 'pages' | 'comparisons',
  config: RateLimitConfig,
  store?: RateLimitStore,
): RequestHandler {
  const limit = name === 'comparisons' ? config.comparisons : config.scanCreations;
  return limiter(limit, config.scanWindowMs, store?.(name), (_req, res) =>
    authenticatedUser(res)._id.toHexString(),
  );
}
