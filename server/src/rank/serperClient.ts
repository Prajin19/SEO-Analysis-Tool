import { z } from 'zod';
import { AppError } from '../lib/errors.js';

/**
 * Client for the Serper.dev Google Search API, used to look up keyword rankings.
 *
 * - **Why plain `fetch`, not safeHttp:** the URL is a fixed, trusted host chosen by us, not
 *   by a user. safeHttp exists to stop user-supplied URLs reaching internal addresses
 *   (SSRF). Only the search *query* is user-influenced, and it travels in the JSON body.
 *   The ESLint rule that forbids `fetch` covers scanner and script code only.
 * - **Validated output:** the response is checked with Zod and reduced to the organic
 *   results we use. A response that doesn't match is an error, never a guess.
 * - **Classified errors** (plan decision D10). `SerperError.retryable` says whether BullMQ
 *   should try again:
 *   - retryable: 408, 429, 5xx, timeouts and network errors (temporary problems);
 *   - not retryable: 401/403 (bad key), out of credits, other 4xx, and malformed responses.
 *     Retrying those can't succeed and would use up attempts (and possibly credits).
 * - **The API key never appears in errors or logs.** Error messages contain only the HTTP
 *   status and a fixed description, never response bodies or request headers.
 */

export const SERPER_SEARCH_URL = 'https://google.serper.dev/search';
export const SERPER_TIMEOUT_MS = 10_000;
/** Results requested per search (plan decision D7): one page, one credit. */
export const SERPER_RESULTS = 10;

/** One organic result, as kept from the response. */
export interface OrganicResult {
  /** 1-based position among the organic results. */
  position: number;
  link: string;
  title: string | null;
}

/** What a search returns, and what the SERP cache stores. */
export interface SerpResult {
  organic: OrganicResult[];
}

export interface SearchRequest {
  /** The keyword, as typed by the user. */
  query: string;
  /** Lowercase ISO 3166-1 alpha-2 country code (Serper's `gl`). */
  country: string;
}

export interface SerperClient {
  /** @throws SerperError */
  search(request: SearchRequest): Promise<SerpResult>;
}

export type SerperErrorCode =
  | 'SERPER_AUTH'
  | 'SERPER_NO_CREDITS'
  | 'SERPER_RATE_LIMITED'
  | 'SERPER_UNAVAILABLE'
  | 'SERPER_TIMEOUT'
  | 'SERPER_NETWORK'
  | 'SERPER_REJECTED'
  | 'SERPER_BAD_RESPONSE';

const RETRYABLE: ReadonlySet<SerperErrorCode> = new Set([
  'SERPER_RATE_LIMITED',
  'SERPER_UNAVAILABLE',
  'SERPER_TIMEOUT',
  'SERPER_NETWORK',
]);

export class SerperError extends AppError {
  readonly retryable: boolean;

  constructor(
    public override readonly code: SerperErrorCode,
    message: string,
    details?: { status?: number },
    options?: { cause?: unknown },
  ) {
    super(code, message, details, options);
    this.name = 'SerperError';
    this.retryable = RETRYABLE.has(code);
  }
}

/** The parts of a Serper response we rely on. Unknown fields are ignored. */
const SerperResponseSchema = z.object({
  organic: z
    .array(
      // A link is kept as text: one odd link shouldn't fail the whole search. Position
      // matching skips links that aren't valid URLs.
      z.object({ link: z.string(), title: z.string().optional() }),
    )
    .optional(),
});

/** Serper's error bodies look like `{ "message": "Not enough credits", "statusCode": 400 }`. */
const SerperErrorBodySchema = z.object({ message: z.string() });

/** Maps a non-2xx status (and, for 400/402, the error body) to an error. */
export function classifyStatus(status: number, body: string): SerperError {
  const details = { status };
  if (status === 401 || status === 403) {
    return new SerperError('SERPER_AUTH', 'Serper rejected the API key', details);
  }
  if (status === 402 || (status === 400 && mentionsCredits(body))) {
    return new SerperError('SERPER_NO_CREDITS', 'Serper account is out of credits', details);
  }
  if (status === 429) {
    return new SerperError('SERPER_RATE_LIMITED', 'Serper rate limit reached', details);
  }
  if (status === 408 || status >= 500) {
    return new SerperError('SERPER_UNAVAILABLE', `Serper is unavailable (HTTP ${status})`, details);
  }
  return new SerperError(
    'SERPER_REJECTED',
    `Serper rejected the request (HTTP ${status})`,
    details,
  );
}

function mentionsCredits(body: string): boolean {
  try {
    const parsed = SerperErrorBodySchema.safeParse(JSON.parse(body));
    return parsed.success && /credit/i.test(parsed.data.message);
  } catch {
    return false;
  }
}

export interface SerperClientOptions {
  apiKey: string;
  /** Injectable for tests. Defaults to Node's global fetch. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export function createSerperClient({
  apiKey,
  fetch: fetchImpl = fetch,
  timeoutMs = SERPER_TIMEOUT_MS,
}: SerperClientOptions): SerperClient {
  return {
    async search({ query, country }) {
      let response: Response;
      let body: string;
      try {
        response = await fetchImpl(SERPER_SEARCH_URL, {
          method: 'POST',
          headers: { 'X-API-KEY': apiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({ q: query, gl: country, num: SERPER_RESULTS }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        body = await response.text();
      } catch (err) {
        if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
          throw new SerperError('SERPER_TIMEOUT', `Serper did not respond within ${timeoutMs} ms`);
        }
        // The cause (e.g. ECONNRESET) helps debugging and never contains request headers.
        throw new SerperError('SERPER_NETWORK', 'Could not reach Serper', undefined, {
          cause: err,
        });
      }

      if (!response.ok) throw classifyStatus(response.status, body);

      let json: unknown;
      try {
        json = JSON.parse(body);
      } catch {
        throw new SerperError('SERPER_BAD_RESPONSE', 'Serper returned invalid JSON', {
          status: response.status,
        });
      }
      const parsed = SerperResponseSchema.safeParse(json);
      if (!parsed.success) {
        throw new SerperError('SERPER_BAD_RESPONSE', 'Serper returned an unexpected response', {
          status: response.status,
        });
      }
      return {
        organic: (parsed.data.organic ?? []).map((result, index) => ({
          position: index + 1,
          link: result.link,
          title: result.title ?? null,
        })),
      };
    },
  };
}
