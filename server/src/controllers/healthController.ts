import { HealthResponseSchema } from '@seo/shared';
import type { RequestHandler } from 'express';
import type { Db } from 'mongodb';
import { sendError, sendJson } from './respond.js';

/**
 * GET /api/health: 200 when the database answers a ping, 503 when it doesn't.
 * Used by uptime checks and by the hosting platform to know the service is ready.
 */
export function createHealthController(db: Db): { check: RequestHandler } {
  return {
    async check(_req, res) {
      try {
        await db.command({ ping: 1 });
      } catch {
        sendError(res, 503, 'DB_UNAVAILABLE', 'The database is not reachable');
        return;
      }
      sendJson(res, 200, HealthResponseSchema, { status: 'ok', db: 'up' });
    },
  };
}
