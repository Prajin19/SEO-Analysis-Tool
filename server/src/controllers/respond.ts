import { ApiErrorSchema } from '@seo/shared';
import type { Response } from 'express';
import type { z } from 'zod';
import { AppError } from '../lib/errors.js';

/**
 * Small response helpers shared by controllers and the error handler.
 */

/**
 * True when the client has gone away (closed the connection before the response).
 * A scan keeps running and saves its result anyway; there is simply no one to answer.
 */
export function isClientGone(res: Response): boolean {
  return res.destroyed || res.socket === null || res.socket.destroyed;
}

/**
 * Validates `body` against the shared response schema, then sends it. A schema failure here
 * means our own data is wrong (a server bug), so the ZodError propagates and the error
 * handler answers 500. If the client has already gone, nothing is sent.
 */
export function sendJson<T extends z.ZodType>(
  res: Response,
  status: number,
  schema: T,
  body: z.input<T>,
): void {
  const validated = schema.parse(body);
  if (isClientGone(res)) return;
  res.status(status).json(validated);
}

/** Sends the shared error shape `{ error: { code, message, details? } }`. */
export function sendError(
  res: Response,
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
): void {
  sendJson(res, status, ApiErrorSchema, {
    error: details === undefined ? { code, message } : { code, message, details },
  });
}

/**
 * Validates request input (body, query) against a schema. Unlike a response validation
 * failure, invalid input is the client's mistake: it becomes a 400 VALIDATION_ERROR with
 * the problems listed in `details.issues`.
 */
export function parseRequest<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;

  const issues = result.error.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));
  throw new AppError('VALIDATION_ERROR', issues[0]?.message ?? 'Invalid request', { issues });
}
