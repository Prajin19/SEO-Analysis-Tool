import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { createErrorHandler } from '../../src/middleware/errorHandler.js';

/**
 * The "response already started" branch can't be reached through the real routes (they send
 * one complete JSON body), so it is checked directly.
 */
describe('createErrorHandler: error after the response has started', () => {
  it('logs through the redacting logger and aborts the connection, without calling next()', () => {
    const logError = vi.fn();
    const destroy = vi.fn();
    const next = vi.fn();
    const res = { headersSent: true, destroy } as unknown as Response;
    const err = new Error('boom');

    createErrorHandler(logError)(err, {} as Request, res, next);

    expect(logError).toHaveBeenCalledWith('Request failed after the response started', err);
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(next).not.toHaveBeenCalled(); // Express's own handler would print the raw stack
  });
});
