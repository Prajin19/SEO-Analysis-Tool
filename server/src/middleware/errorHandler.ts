import type { ErrorRequestHandler, RequestHandler } from 'express';
import { findAppError } from '../lib/errors.js';
import { isClientGone, sendError } from '../controllers/respond.js';

/**
 * One place that turns every failure into the shared error shape
 * `{ error: { code, message, details? } }`:
 *
 * | Failure                                   | Status | code                         |
 * |-------------------------------------------|--------|------------------------------|
 * | invalid input (AppError VALIDATION_ERROR)  | 400    | VALIDATION_ERROR             |
 * | malformed JSON body                       | 400    | INVALID_JSON                 |
 * | other body problems (e.g. bad charset)    | 4xx    | BAD_REQUEST                  |
 * | body over the size limit                  | 413    | PAYLOAD_TOO_LARGE            |
 * | no valid session                          | 401    | UNAUTHENTICATED              |
 * | wrong email or password                   | 401    | INVALID_CREDENTIALS          |
 * | request from a disallowed origin (CSRF)   | 403    | CSRF_ORIGIN                  |
 * | unknown scan, keyword or route            | 404    | NOT_FOUND                    |
 * | email already registered                  | 409    | EMAIL_TAKEN                  |
 * | keyword already tracked                   | 409    | KEYWORD_EXISTS               |
 * | nothing to compare a keyword with          | 409    | COMPARISON_NOT_POSSIBLE      |
 * | body that isn't JSON                      | 415    | UNSUPPORTED_MEDIA_TYPE       |
 * | keyword limit (3 per user) reached        | 422    | KEYWORD_LIMIT                |
 * | too many requests                         | 429    | RATE_LIMITED (+ Retry-After) |
 * | scan status couldn't be saved             | 500    | SCAN_STATE_CONFLICT          |
 * | anything else (bugs, database errors)     | 500    | INTERNAL_ERROR, generic text |
 *
 * Unexpected errors are logged, but the client only ever sees a generic message, never a
 * stack trace or internal detail.
 */

/** AppError codes that may be shown to the client, with their HTTP status. */
const PUBLIC_APP_ERRORS: Record<string, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHENTICATED: 401,
  INVALID_CREDENTIALS: 401,
  CSRF_ORIGIN: 403,
  NOT_FOUND: 404,
  EMAIL_TAKEN: 409,
  KEYWORD_EXISTS: 409,
  COMPARISON_NOT_POSSIBLE: 409,
  UNSUPPORTED_MEDIA_TYPE: 415,
  KEYWORD_LIMIT: 422,
  RATE_LIMITED: 429,
  SCAN_STATE_CONFLICT: 500,
};

interface BodyParserError extends Error {
  type?: string;
  status?: number;
  expose?: boolean;
}

export const notFoundHandler: RequestHandler = (_req, res) => {
  sendError(res, 404, 'NOT_FOUND', 'Route not found');
};

export function createErrorHandler(
  logError: (message: string, err: unknown) => void,
): ErrorRequestHandler {
  return (err: unknown, _req, res, _next) => {
    // Too late to send a JSON error: part of a response is already on the wire. Log it
    // (redacted) and abort the connection, so the client can't mistake a truncated body for
    // a complete one. Not calling next(err): Express's built-in handler would print the raw
    // stack trace, unredacted.
    if (res.headersSent) {
      logError('Request failed after the response started', err);
      res.destroy();
      return;
    }
    if (isClientGone(res)) {
      logError('Request failed after the client disconnected', err);
      return;
    }

    const appError = findAppError(err);
    const appStatus = appError ? PUBLIC_APP_ERRORS[appError.code] : undefined;
    if (appError && appStatus !== undefined) {
      if (appStatus >= 500) logError('Request failed', err);
      sendError(res, appStatus, appError.code, appError.message, appError.details);
      return;
    }

    // Errors from express.json() (body-parser): the client's fault, safe to classify.
    const bodyError = err as BodyParserError;
    if (bodyError.type === 'entity.parse.failed') {
      sendError(res, 400, 'INVALID_JSON', 'The request body is not valid JSON');
      return;
    }
    if (bodyError.type === 'entity.too.large') {
      sendError(res, 413, 'PAYLOAD_TOO_LARGE', 'The request body is too large');
      return;
    }
    if (bodyError.expose && bodyError.status && bodyError.status >= 400 && bodyError.status < 500) {
      sendError(res, bodyError.status, 'BAD_REQUEST', 'The request body could not be read');
      return;
    }

    logError('Unexpected error while handling a request', err);
    sendError(res, 500, 'INTERNAL_ERROR', 'An unexpected error occurred');
  };
}
