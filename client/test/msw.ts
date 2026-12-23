import { HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

/** The mock network for all tests; each test adds the handlers it needs with `server.use`. */
export const server = setupServer();

/** The API's error shape, with an optional status and headers. */
export function apiError(
  status: number,
  code: string,
  message: string,
  init: { details?: Record<string, unknown>; headers?: Record<string, string> } = {},
) {
  return HttpResponse.json(
    { error: { code, message, ...(init.details ? { details: init.details } : {}) } },
    { status, headers: init.headers },
  );
}

export const API = 'http://localhost:5173/api';
