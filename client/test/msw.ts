import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';

export const API = 'http://localhost:5173/api';

/**
 * The mock network for all tests; each test adds the handlers it needs with `server.use`. Many
 * tests pass through the dashboard, so its chart data has a default: no scans. A keyword's page asks
 * for its comparison, which defaults to "no check yet".
 */
export const server = setupServer(
  http.get(`${API}/scans/trends`, () => HttpResponse.json({ items: [], truncated: false })),
  http.get(`${API}/keywords/:id/comparison`, () =>
    HttpResponse.json({ obstacle: 'not-checked', comparison: null }),
  ),
);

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
