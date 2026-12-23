import { createHash, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import { AppError } from '../lib/errors.js';

export interface CronOptions {
  /** The host sends it as `Authorization: Bearer <secret>`. */
  secret: string;
  /** Enqueues due rank checks and open reports, and runs them. */
  runDaily: () => Promise<void>;
}

/** Compares in constant time; hashing first gives both sides the same length. */
function matches(given: string, expected: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/**
 * GET /api/cron/daily: called once a day by Vercel's scheduler (which only sends GET). Without
 * the secret it answers 401. Calling it twice is harmless: job ids and runIds are per slot.
 */
export function createCronController({ secret, runDaily }: CronOptions): { daily: RequestHandler } {
  return {
    async daily(req, res) {
      if (!matches(req.get('authorization') ?? '', `Bearer ${secret}`)) {
        throw new AppError('UNAUTHENTICATED', 'Authentication required');
      }
      await runDaily();
      res.status(204).end();
    },
  };
}
