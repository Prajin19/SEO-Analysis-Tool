import { ApiErrorSchema } from '@seo/shared';
import type { ZodType } from 'zod';

/**
 * The one place that talks HTTP to the API. Every request:
 * - goes to `/api/...` on the page's own origin (the Vite dev proxy, or the same host in
 *   production), with `credentials: 'same-origin'` so the HttpOnly session cookie is sent;
 * - sends JSON with `Content-Type: application/json` when it has a body (the server rejects
 *   other bodies with 415). The browser adds the `Origin` header itself, which the server's
 *   CSRF check compares with APP_ORIGINS;
 * - validates the response with the shared Zod schema, so a mismatch between client and
 *   server shows up as a clear error instead of `undefined` deep inside a component.
 *
 * Failures become an `ApiError`. `errorMessage()` turns any error into a sentence for users.
 */

export class ApiError extends Error {
  constructor(
    /** HTTP status, or null when the server couldn't be reached. */
    readonly status: number | null,
    /** The API's error code (`KEYWORD_LIMIT`, …), or NETWORK_ERROR / BAD_RESPONSE. */
    readonly code: string,
    message: string,
    readonly details?: Readonly<Record<string, unknown>>,
    /** From the `Retry-After` header on 429 responses, in seconds. */
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

type UnauthorizedHandler = () => void;
let onUnauthorized: UnauthorizedHandler | null = null;

/** Registered by the auth provider: called when a request gets 401 (the session has ended). */
export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  onUnauthorized = handler;
}

export interface RequestOptions<T> {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** Sent as JSON. Leave undefined for body-less requests (GET, DELETE, logout). */
  body?: unknown;
  query?: Record<string, string | undefined>;
  /** Validates the response body. Omit only for responses without a body (204). */
  schema?: ZodType<T>;
  signal?: AbortSignal;
  /**
   * Don't treat a 401 as "session ended": for login (wrong password is a 401) and for the
   * "who am I" check (401 there simply means "not logged in").
   */
  ignoreUnauthorized?: boolean;
}

/** `Retry-After` is either seconds or an HTTP date. */
function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export async function request<T = void>(path: string, options: RequestOptions<T> = {}): Promise<T> {
  const { method = 'GET', body, query, schema, signal, ignoreUnauthorized = false } = options;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== '') params.set(key, value);
  }
  // Always the page's own origin (absolute, so it also works with Node's fetch in tests).
  const url = `${window.location.origin}/api${path}${params.size > 0 ? `?${params.toString()}` : ''}`;

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError(null, 'NETWORK_ERROR', 'Could not reach the server');
  }

  const payload = await readJson(response);

  if (!response.ok) {
    const parsed = ApiErrorSchema.safeParse(payload);
    const error = parsed.success
      ? new ApiError(
          response.status,
          parsed.data.error.code,
          parsed.data.error.message,
          parsed.data.error.details,
          parseRetryAfter(response.headers.get('Retry-After')),
        )
      : new ApiError(response.status, `HTTP_${response.status}`, response.statusText);
    if (response.status === 401 && !ignoreUnauthorized) onUnauthorized?.();
    throw error;
  }

  if (!schema) return undefined as T;
  const result = schema.safeParse(payload);
  if (!result.success) {
    throw new ApiError(response.status, 'BAD_RESPONSE', 'Unexpected response from the server');
  }
  return result.data;
}

/** "30 seconds", "2 minutes", "1 hour". */
export function formatWait(seconds: number): string {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? '' : 's'}`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.ceil(minutes / 60);
  return `${hours} hour${hours === 1 ? '' : 's'}`;
}

/** A sentence a user can act on, for any error thrown by an API call. */
export function errorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong. Please try again.';
  switch (error.code) {
    case 'NETWORK_ERROR':
      return "Can't reach the server. Check your connection, and that the API is running.";
    case 'UNAUTHENTICATED':
      return 'Your session has ended. Please log in again.';
    case 'INVALID_CREDENTIALS':
      return 'Wrong email or password.';
    case 'EMAIL_TAKEN':
      return 'An account with this email already exists. Try logging in instead.';
    case 'CSRF_ORIGIN':
      return (
        'The server refused this request because it came from an address it does not trust. ' +
        'Open the app from its usual address (http://localhost:5173 locally) and try again.'
      );
    case 'KEYWORD_EXISTS':
      return 'You are already tracking this keyword for this domain and country.';
    case 'KEYWORD_LIMIT': {
      const limit = typeof error.details?.limit === 'number' ? error.details.limit : 3;
      return `You can track at most ${limit} keywords. Delete one to add another.`;
    }
    case 'RATE_LIMITED':
      return error.retryAfterSeconds !== undefined
        ? `Too many requests. Try again in ${formatWait(error.retryAfterSeconds)}.`
        : 'Too many requests. Please wait a little and try again.';
    case 'NOT_FOUND':
      return 'Not found. It may have been deleted, or it belongs to another account.';
    case 'VALIDATION_ERROR':
      // The server's validation messages are written for people ("url must be …").
      return error.message;
    case 'BAD_RESPONSE':
      return 'The server sent an unexpected response. Please try again later.';
    default:
      return error.status !== null && error.status >= 500
        ? 'Something went wrong on the server. Please try again.'
        : error.message || 'Something went wrong. Please try again.';
  }
}
