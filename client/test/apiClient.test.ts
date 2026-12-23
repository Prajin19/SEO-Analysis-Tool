import { HttpResponse, http } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  ApiError,
  errorMessage,
  formatWait,
  request,
  setUnauthorizedHandler,
} from '../src/api/client';
import { authApi, keywordsApi, scansApi } from '../src/api/endpoints';
import { API, apiError, server } from './msw';

const OkSchema = z.object({ ok: z.literal(true) });

async function caught(promise: Promise<unknown>): Promise<ApiError> {
  const err = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ApiError);
  return err as ApiError;
}

describe('request()', () => {
  it('sends same-origin credentials and JSON, and validates the response', async () => {
    let seen: Request | undefined;
    server.use(
      http.post(`${API}/thing`, async ({ request: req }) => {
        seen = req.clone();
        return HttpResponse.json({ ok: true });
      }),
    );

    expect(await request('/thing', { method: 'POST', body: { a: 1 }, schema: OkSchema })).toEqual({
      ok: true,
    });
    expect(seen?.headers.get('content-type')).toBe('application/json');
    expect(seen?.headers.get('accept')).toBe('application/json');
    expect(seen?.credentials).toBe('same-origin');
    expect(await seen?.json()).toEqual({ a: 1 });
  });

  it('sends no Content-Type without a body, and drops empty query parameters', async () => {
    let seen: Request | undefined;
    server.use(
      http.get(`${API}/thing`, ({ request: req }) => {
        seen = req;
        return HttpResponse.json({ ok: true });
      }),
    );
    await request('/thing', { query: { a: 'x y', b: undefined, c: '' }, schema: OkSchema });
    expect(seen?.headers.get('content-type')).toBeNull();
    expect(new URL(seen!.url).search).toBe('?a=x+y');
  });

  it('returns undefined for 204 No Content', async () => {
    server.use(http.delete(`${API}/thing`, () => new HttpResponse(null, { status: 204 })));
    expect(await request('/thing', { method: 'DELETE' })).toBeUndefined();
  });

  it('turns the API error shape into an ApiError with code, message and details', async () => {
    server.use(
      http.post(`${API}/keywords`, () =>
        apiError(422, 'KEYWORD_LIMIT', 'You can track at most 3 keywords', {
          details: { limit: 3 },
        }),
      ),
    );
    const err = await caught(request('/keywords', { method: 'POST', body: {} }));
    expect(err).toMatchObject({ status: 422, code: 'KEYWORD_LIMIT', details: { limit: 3 } });
    expect(errorMessage(err)).toBe('You can track at most 3 keywords. Delete one to add another.');
  });

  it('reads Retry-After on 429', async () => {
    server.use(
      http.post(`${API}/scans`, () =>
        apiError(429, 'RATE_LIMITED', 'Too many requests', { headers: { 'Retry-After': '90' } }),
      ),
    );
    const err = await caught(request('/scans', { method: 'POST', body: {} }));
    expect(err.retryAfterSeconds).toBe(90);
    expect(errorMessage(err)).toBe('Too many requests. Try again in 2 minutes.');
  });

  it('a network failure becomes NETWORK_ERROR', async () => {
    server.use(http.get(`${API}/thing`, () => HttpResponse.error()));
    const err = await caught(request('/thing'));
    expect(err).toMatchObject({ status: null, code: 'NETWORK_ERROR' });
    expect(errorMessage(err)).toMatch(/can't reach the server/i);
  });

  it('a response that does not match the schema becomes BAD_RESPONSE', async () => {
    server.use(http.get(`${API}/thing`, () => HttpResponse.json({ ok: 'yes' })));
    const err = await caught(request('/thing', { schema: OkSchema }));
    expect(err.code).toBe('BAD_RESPONSE');
  });

  it('a non-JSON error (e.g. a proxy page) still becomes an ApiError', async () => {
    server.use(
      http.get(`${API}/thing`, () => new HttpResponse('<html>Bad gateway</html>', { status: 502 })),
    );
    const err = await caught(request('/thing'));
    expect(err).toMatchObject({ status: 502, code: 'HTTP_502' });
    expect(errorMessage(err)).toBe('Something went wrong on the server. Please try again.');
  });

  it('calls the unauthorized handler on 401, unless told to ignore it', async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    server.use(http.get(`${API}/thing`, () => apiError(401, 'UNAUTHENTICATED', 'Log in')));

    await caught(request('/thing'));
    expect(handler).toHaveBeenCalledTimes(1);
    await caught(request('/thing', { ignoreUnauthorized: true }));
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe('errorMessage()', () => {
  it.each([
    ['CSRF_ORIGIN', 403, /address it does not trust/],
    ['KEYWORD_EXISTS', 409, /already tracking this keyword/],
    ['EMAIL_TAKEN', 409, /already exists/],
    ['INVALID_CREDENTIALS', 401, /wrong email or password/i],
    ['UNAUTHENTICATED', 401, /log in again/],
  ])('%s gives a specific message', (code, status, expected) => {
    expect(errorMessage(new ApiError(status, code, 'server text'))).toMatch(expected);
  });

  it('shows validation messages from the server as they are', () => {
    expect(
      errorMessage(new ApiError(400, 'VALIDATION_ERROR', 'url must be an absolute http(s) URL')),
    ).toBe('url must be an absolute http(s) URL');
  });

  it('handles errors that are not ApiErrors', () => {
    expect(errorMessage(new Error('boom'))).toBe('Something went wrong. Please try again.');
  });

  it.each([
    [1, '1 second'],
    [59, '59 seconds'],
    [60, '1 minute'],
    [61, '2 minutes'],
    [3600, '1 hour'],
    [3601, '2 hours'],
  ])('formatWait(%i) = %s', (seconds, text) => {
    expect(formatWait(seconds)).toBe(text);
  });
});

describe('endpoints', () => {
  const user = {
    id: '665f1c2e9b1d4a0012345678',
    email: 'ann@example.com',
    createdAt: '2026-11-29T06:00:00.000Z',
  };

  it('authApi.me() returns null on 401 without treating it as an expired session', async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    server.use(http.get(`${API}/auth/me`, () => apiError(401, 'UNAUTHENTICATED', 'Log in')));
    expect(await authApi.me()).toBeNull();
    expect(handler).not.toHaveBeenCalled();
  });

  it('authApi.me() returns the user', async () => {
    server.use(http.get(`${API}/auth/me`, () => HttpResponse.json({ user })));
    expect(await authApi.me()).toEqual(user);
  });

  it('a wrong password is INVALID_CREDENTIALS, not a session expiry', async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    server.use(http.post(`${API}/auth/login`, () => apiError(401, 'INVALID_CREDENTIALS', 'Wrong')));
    const err = await caught(authApi.login({ email: 'ann@example.com', password: 'nope' }));
    expect(err.code).toBe('INVALID_CREDENTIALS');
    expect(handler).not.toHaveBeenCalled();
  });

  it('scansApi.list passes limit, cursor and hostname', async () => {
    let search = '';
    server.use(
      http.get(`${API}/scans`, ({ request: req }) => {
        search = new URL(req.url).search;
        return HttpResponse.json({ items: [], nextCursor: null });
      }),
    );
    await scansApi.list({ limit: 5, cursor: 'abc', hostname: 'example.com' });
    expect(search).toBe('?limit=5&cursor=abc&hostname=example.com');
  });

  it('keywordsApi.rankings passes the from/to range', async () => {
    let search = '';
    server.use(
      http.get(`${API}/keywords/:id/rankings`, ({ request: req }) => {
        search = new URL(req.url).search;
        return HttpResponse.json({ items: [] });
      }),
    );
    await keywordsApi.rankings('665f1c2e9b1d4a0012345678', {
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-11-30T23:59:59.999Z',
    });
    expect(new URLSearchParams(search).get('from')).toBe('2026-11-01T00:00:00.000Z');
    expect(new URLSearchParams(search).get('to')).toBe('2026-11-30T23:59:59.999Z');
  });
});
