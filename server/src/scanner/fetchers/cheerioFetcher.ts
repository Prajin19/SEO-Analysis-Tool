import { AppError } from '../../lib/errors.js';
import type { SafeHttpClient } from '../../net/safeHttp.js';
import type { PageInput } from '../types.js';

/**
 * Static page fetcher: downloads the HTML through the SSRF-guarded `safeHttp` client and
 * returns exactly the `PageInput` that `analyzePage()` (which parses with Cheerio) needs.
 * No JavaScript is executed; the browser fallback for JS-rendered pages comes later.
 *
 * Failures are `AppError`s: every `safeHttp` code passes through unchanged, plus `NOT_HTML`
 * when the response isn't `text/html`.
 *
 * The client is passed in rather than created here, so the caller controls its lifetime
 * (closing it when a CLI run ends) and tests can supply one configured for a local server.
 */

export const PAGE_FETCH_LIMITS = {
  timeoutMs: 10_000,
  maxBodyBytes: 2 * 1024 * 1024,
  maxRedirects: 5,
} as const;

const ACCEPT_HTML = 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1';

export async function fetchPage(client: SafeHttpClient, url: string): Promise<PageInput> {
  const response = await client.request(url, {
    method: 'GET',
    headers: { accept: ACCEPT_HTML },
    ...PAGE_FETCH_LIMITS,
  });

  const contentType = response.headers['content-type'];
  if (mediaType(contentType) !== 'text/html') {
    throw new AppError('NOT_HTML', 'The URL did not return an HTML page', {
      contentType: contentType ?? null,
      status: response.status,
    });
  }

  return {
    html: decode(response.body, charsetOf(contentType)),
    finalUrl: response.url,
    fetchInfo: {
      status: response.status,
      headers: response.headers,
      ttfbMs: response.ttfbMs,
      totalMs: response.totalMs,
      htmlBytes: response.body.length,
      redirects: response.redirects,
    },
  };
}

/** "Text/HTML; charset=UTF-8" → "text/html". Missing header → null. */
function mediaType(contentType: string | undefined): string | null {
  if (contentType === undefined) return null;
  return (contentType.split(';')[0] ?? '').trim().toLowerCase();
}

/** The charset parameter of a Content-Type header, if present. */
function charsetOf(contentType: string | undefined): string | undefined {
  const match = /;\s*charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType ?? '');
  return match?.[1];
}

/**
 * Decodes the body with the declared charset, falling back to UTF-8 when none is declared
 * or the label is unknown. A UTF-8 byte-order mark is stripped. Charsets declared only in
 * `<meta charset>` aren't sniffed; UTF-8 is by far the most common case.
 */
function decode(body: Buffer, charset: string | undefined): string {
  if (charset !== undefined) {
    try {
      return new TextDecoder(charset).decode(body);
    } catch {
      // Unknown charset label: fall through to UTF-8.
    }
  }
  return new TextDecoder('utf-8').decode(body);
}
