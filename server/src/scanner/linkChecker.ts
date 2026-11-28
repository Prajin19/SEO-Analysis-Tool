import {
  LinkCheckResultsSchema,
  METRIC_LIMITS,
  type LinkCheckResults,
  type UnverifiedReason,
} from '@seo/shared';
import { findAppError } from '../lib/errors.js';
import type { SafeHttpClient } from '../net/safeHttp.js';

/**
 * Checks the page's link candidates for broken links. Every request goes through the
 * SSRF-guarded `safeHttp` client, so a link (or a redirect from it) to an internal address is
 * never fetched. It is reported as `unverified` with reason `BLOCKED`.
 *
 * Per link:
 * 1. Send `HEAD`. If the server answers 405 or 501 (HEAD not supported), retry once with a
 *    `GET` that asks for the first 1 KB (`Range`) and discards the body as soon as the
 *    headers arrive.
 * 2. Classify the final answer: 404/410 is **broken**; 2xx/3xx is **ok**, or **redirected**
 *    if redirects were followed; anything else, and every timeout, network or policy error,
 *    is **unverified**. Only confirmed 404/410 count as broken, to avoid false positives.
 *
 * At most `CONCURRENCY` links are checked at once, to stay polite to the target site.
 * Results keep the input order, so the output is deterministic.
 */

export const LINK_CHECK_LIMITS = { timeoutMs: 5_000, maxRedirects: 5 } as const;
export const CONCURRENCY = 5;

type Outcome =
  | { kind: 'ok' }
  | { kind: 'redirected'; url: string; finalUrl: string; status: number }
  | { kind: 'broken'; url: string; status: 404 | 410 }
  | { kind: 'unverified'; url: string; reason: UnverifiedReason; status: number | null };

export async function checkLinks(
  client: SafeHttpClient,
  urls: readonly string[],
  limits: { timeoutMs: number; maxRedirects: number } = LINK_CHECK_LIMITS,
): Promise<LinkCheckResults> {
  const targets = urls.slice(0, METRIC_LIMITS.maxLinkCandidates);
  const outcomes = await mapWithConcurrency(targets, CONCURRENCY, (url) =>
    checkLink(client, url, limits),
  );

  const results: LinkCheckResults = {
    checked: outcomes.length,
    ok: 0,
    broken: [],
    redirected: [],
    unverified: [],
  };
  for (const outcome of outcomes) {
    if (outcome.kind === 'ok') results.ok++;
    else if (outcome.kind === 'broken')
      results.broken.push({ url: outcome.url, status: outcome.status });
    else if (outcome.kind === 'redirected') {
      results.redirected.push({
        url: outcome.url,
        finalUrl: outcome.finalUrl,
        status: outcome.status,
      });
    } else {
      results.unverified.push({ url: outcome.url, reason: outcome.reason, status: outcome.status });
    }
  }
  return LinkCheckResultsSchema.parse(results);
}

async function checkLink(
  client: SafeHttpClient,
  url: string,
  limits: { timeoutMs: number; maxRedirects: number },
): Promise<Outcome> {
  const common = { ...limits, maxBodyBytes: 1024 };
  try {
    let response = await client.request(url, { ...common, method: 'HEAD' });
    if (response.status === 405 || response.status === 501) {
      response = await client.request(url, {
        ...common,
        method: 'GET',
        headers: { range: 'bytes=0-1023' },
        discardBody: true,
      });
    }

    const { status } = response;
    if (status === 404 || status === 410) return { kind: 'broken', url, status };
    if (status >= 200 && status < 400) {
      return response.redirects > 0
        ? { kind: 'redirected', url, finalUrl: response.url, status }
        : { kind: 'ok' };
    }
    return { kind: 'unverified', url, reason: 'HTTP_STATUS', status };
  } catch (err) {
    return { kind: 'unverified', url, reason: reasonFor(err), status: null };
  }
}

/** Maps a safeHttp error code to an unverified reason. */
function reasonFor(err: unknown): UnverifiedReason {
  switch (findAppError(err)?.code) {
    case 'TIMEOUT':
      return 'TIMEOUT';
    case 'BLOCKED_URL':
    case 'BLOCKED_ADDRESS':
    case 'BLOCKED_REDIRECT':
      return 'BLOCKED';
    case 'TOO_MANY_REDIRECTS':
      return 'TOO_MANY_REDIRECTS';
    default:
      return 'NETWORK_ERROR';
  }
}

/** Runs `fn` over `items` with at most `limit` in flight, keeping results in input order. */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
