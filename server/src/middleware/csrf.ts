import type { Request, RequestHandler } from 'express';
import { AppError } from '../lib/errors.js';

/**
 * CSRF protection for every state-changing request (POST, PUT, PATCH, DELETE), including
 * login, register and logout. It runs before the body is parsed, so a rejected request is
 * never processed at all.
 *
 * 1. **Where does it come from?** The browser's `Origin` header must exactly equal one of
 *    `APP_ORIGINS` (no wildcards, no prefix matching).
 *    - `Origin` present but not allowed → rejected. `Referer` is NOT consulted then: a page
 *      on another site can't make an allowed `Referer` rescue a bad `Origin`.
 *    - `Origin` absent → the origin part of `Referer` must be allowed instead.
 *    - Both absent, or `Referer` unparseable → rejected.
 *    → 403 CSRF_ORIGIN.
 * 2. **JSON only.** A request that carries a body must declare `application/json`. A plain
 *    HTML form on another site can only send form or text bodies, never JSON, so this
 *    closes the classic form-based CSRF route. → 415 UNSUPPORTED_MEDIA_TYPE.
 *    A request without a body (e.g. logout) passes this check, but still needs step 1.
 *
 * Safe methods (GET, HEAD, OPTIONS) change nothing and pass through untouched.
 */

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function createCsrfProtection({
  allowedOrigins,
}: {
  allowedOrigins: readonly string[];
}): RequestHandler {
  const allowed = new Set(allowedOrigins);

  return (req, _res, next) => {
    if (!STATE_CHANGING_METHODS.has(req.method)) {
      next();
      return;
    }

    const origin = req.get('origin');
    const claimed = origin !== undefined ? origin : originOf(req.get('referer'));
    if (claimed === null || !allowed.has(claimed)) {
      throw new AppError('CSRF_ORIGIN', 'Request origin is not allowed');
    }

    if (hasBody(req) && !req.is('application/json')) {
      throw new AppError(
        'UNSUPPORTED_MEDIA_TYPE',
        'Request bodies must be JSON (Content-Type: application/json)',
      );
    }
    next();
  };
}

/** The origin (scheme://host[:port]) of a Referer value, or null if there is none. */
function originOf(referer: string | undefined): string | null {
  if (referer === undefined) return null;
  try {
    const { origin, protocol } = new URL(referer);
    return protocol === 'http:' || protocol === 'https:' ? origin : null;
  } catch {
    return null;
  }
}

/**
 * Whether the request carries a body. `Content-Length: 0` counts as no body: browsers send
 * it for a body-less `fetch(url, { method: 'POST' })`, which is how logout is called.
 */
function hasBody(req: Request): boolean {
  if (req.headers['transfer-encoding'] !== undefined) return true;
  const length = Number(req.headers['content-length'] ?? 0);
  return Number.isFinite(length) && length > 0;
}
