import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { isIP, type LookupFunction } from 'node:net';
import { Agent, request, type Dispatcher } from 'undici';
import { AppError, findAppError } from '../lib/errors.js';
import { isPublicAddress } from './ipPolicy.js';

/**
 * The ONLY HTTP client allowed to fetch user-influenced URLs (page fetches, redirects, link
 * checks). It enforces the SSRF rules in one place:
 *
 * 1. **URL policy:** http/https only, allowed ports only (80/443), no `user:pass@`.
 *    A host written as an IP literal is checked against the IP policy directly, because Node
 *    skips DNS lookup for IP literals.
 * 2. **DNS-rebinding-safe address check:** the connection's own DNS lookup is replaced by a
 *    guarded lookup. It resolves the hostname, rejects the request if *any* resolved address
 *    isn't public, and hands exactly those checked addresses to the socket. There is no
 *    separate "check" lookup that a second, different DNS answer could bypass. The IP we
 *    check is the IP we connect to.
 * 3. **Manual redirects:** every `Location` is resolved against the current URL and re-checked
 *    by rules 1–2 before it is followed, up to `maxRedirects`.
 * 4. **Limits:** one total timeout covers every hop and the body. The body is streamed and
 *    the request is aborted once it exceeds `maxBodyBytes`.
 *
 * Every failure is an `AppError` with one of the `SafeHttpErrorCode` codes.
 */

export type SafeHttpErrorCode =
  | 'BLOCKED_URL'
  | 'BLOCKED_ADDRESS'
  | 'BLOCKED_REDIRECT'
  | 'TOO_MANY_REDIRECTS'
  | 'TIMEOUT'
  | 'BODY_TOO_LARGE'
  | 'NETWORK_ERROR';

export const DEFAULT_ALLOWED_PORTS: readonly number[] = [80, 443];
export const DEFAULT_MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
/** The name sites use for this app in their robots.txt. */
export const BOT_NAME = 'SEOAnalyzerBot';
const USER_AGENT = `${BOT_NAME}/0.1 (portfolio project; on-page SEO checks)`;

/** Resolves a hostname to all of its addresses, like `dns.lookup(host, { all: true })`. */
export type ResolveAll = (
  hostname: string,
  callback: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

const systemResolveAll: ResolveAll = (hostname, callback) =>
  dnsLookup(hostname, { all: true }, callback);

/** Client-wide settings. The defaults are the strict production policy. */
export interface SafeHttpOptions {
  /** Which resolved IPs may be connected to. Default: public unicast only. */
  isAllowedAddress?: (ip: string) => boolean;
  /** Which ports URLs may use. Default: 80 and 443. */
  allowedPorts?: readonly number[];
  /** DNS resolution. Default: the system resolver. Tests inject a stub. */
  resolveAll?: ResolveAll;
  /**
   * Extra headers for an address. Asked again for every redirect, so a password can be limited to
   * one site: the per-request `headers` go along to wherever a redirect leads.
   */
  headersFor?: (url: URL) => Readonly<Record<string, string>> | undefined;
}

/** Per-request settings. */
export interface SafeRequestOptions {
  method?: 'GET' | 'HEAD';
  headers?: Readonly<Record<string, string>>;
  /** Total time for all redirect hops plus the body. */
  timeoutMs: number;
  /** Maximum body size; larger responses fail with BODY_TOO_LARGE. */
  maxBodyBytes: number;
  maxRedirects?: number;
  /**
   * Stop reading the final response as soon as its headers arrive and return an empty body.
   * For checks that only need the status (link checks), so a server that ignores a `Range`
   * header can't cause a needless download or a BODY_TOO_LARGE error.
   */
  discardBody?: boolean;
}

export interface SafeResponse {
  /** URL of the final response, after redirects. */
  url: string;
  status: number;
  /** Response headers with lowercase names; repeated headers are joined with ", ". */
  headers: Record<string, string>;
  /** Response body (empty for HEAD). */
  body: Buffer;
  redirects: number;
  /** Time from sending the final request to receiving its response headers. */
  ttfbMs: number;
  /** Time for the whole operation: every hop plus the body. */
  totalMs: number;
}

export interface SafeHttpClient {
  request(url: string, options: SafeRequestOptions): Promise<SafeResponse>;
  /**
   * Closes pooled connections after in-flight requests finish (call when a CLI run or test
   * finishes).
   */
  close(): Promise<void>;
  /** Aborts in-flight requests and closes every connection now (shutdown past its deadline). */
  destroy(): Promise<void>;
}

export function createSafeHttp(options: SafeHttpOptions = {}): SafeHttpClient {
  const isAllowedAddress = options.isAllowedAddress ?? isPublicAddress;
  const allowedPorts = options.allowedPorts ?? DEFAULT_ALLOWED_PORTS;
  const agent = new Agent({
    connect: {
      lookup: createGuardedLookup(options.resolveAll ?? systemResolveAll, isAllowedAddress),
    },
  });

  /** Applies the URL policy (rule 1). Throws BLOCKED_URL or BLOCKED_ADDRESS. */
  function checkUrl(url: URL): void {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new AppError('BLOCKED_URL', 'Only http and https URLs are allowed', {
        protocol: url.protocol,
      });
    }
    if (url.username !== '' || url.password !== '') {
      throw new AppError('BLOCKED_URL', 'URLs with embedded credentials are not allowed');
    }
    const port = url.port === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(url.port);
    if (!allowedPorts.includes(port)) {
      throw new AppError('BLOCKED_URL', `Port ${port} is not allowed`, { port });
    }
    const host = url.hostname.replace(/^\[(.*)\]$/, '$1'); // IPv6 literals are bracketed
    if (isIP(host) !== 0 && !isAllowedAddress(host)) {
      throw new AppError('BLOCKED_ADDRESS', 'The URL points to a non-public address');
    }
  }

  async function safeRequest(rawUrl: string, opts: SafeRequestOptions): Promise<SafeResponse> {
    const method = opts.method ?? 'GET';
    const maxRedirects = opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
    const startedAt = performance.now();
    const signal = AbortSignal.timeout(opts.timeoutMs);

    let url = parseUrl(rawUrl);
    checkUrl(url);
    let redirects = 0;

    try {
      for (;;) {
        const hopStartedAt = performance.now();
        const response = await request(url, {
          method,
          headers: { 'user-agent': USER_AGENT, ...opts.headers, ...options.headersFor?.(url) },
          dispatcher: agent,
          signal,
        });
        const ttfbMs = performance.now() - hopStartedAt;
        const headers = normalizeHeaders(response.headers);
        const location = headers.location;

        if (REDIRECT_STATUSES.has(response.statusCode) && location !== undefined) {
          await response.body.dump();
          if (redirects >= maxRedirects) {
            throw new AppError('TOO_MANY_REDIRECTS', `More than ${maxRedirects} redirects`, {
              maxRedirects,
            });
          }
          redirects++;
          try {
            url = parseUrl(location, url);
            checkUrl(url);
          } catch (err) {
            throw asRedirectError(err);
          }
          continue;
        }

        let body: Buffer;
        if (method === 'HEAD') {
          await response.body.dump();
          body = Buffer.alloc(0);
        } else if (opts.discardBody) {
          abortBody(response.body);
          body = Buffer.alloc(0);
        } else {
          body = await readBody(response.body, headers['content-length'], opts.maxBodyBytes);
        }

        return {
          url: url.href,
          status: response.statusCode,
          headers,
          body,
          redirects,
          ttfbMs,
          totalMs: performance.now() - startedAt,
        };
      }
    } catch (err) {
      throw classifyError(err, signal, redirects > 0);
    }
  }

  return { request: safeRequest, close: () => agent.close(), destroy: () => agent.destroy() };
}

/**
 * Wraps a resolver so the socket can only ever connect to addresses that passed the policy
 * (rule 2). Node calls this during `net.connect`/`tls.connect`, so the checked addresses are
 * the ones used. It supports both callback forms Node uses: a single address, or `all: true`
 * (used by the Happy Eyeballs connection algorithm).
 */
export function createGuardedLookup(
  resolveAll: ResolveAll,
  isAllowedAddress: (ip: string) => boolean,
): LookupFunction {
  return (hostname, lookupOptions, callback) => {
    resolveAll(hostname, (err, addresses) => {
      if (err) {
        callback(err, '', 0);
        return;
      }
      // Reject if ANY address is non-public: a mixed answer could still route internally.
      // The message deliberately omits the resolved IP, to avoid leaking internal DNS data.
      if (addresses.length === 0 || addresses.some((a) => !isAllowedAddress(a.address))) {
        callback(
          new AppError('BLOCKED_ADDRESS', 'The host resolves to a non-public address', {
            hostname,
          }),
          '',
          0,
        );
        return;
      }

      const family = lookupOptions.family;
      const wanted =
        family === 4 || family === 6 ? addresses.filter((a) => a.family === family) : addresses;
      const first = wanted[0];
      if (!first) {
        callback(
          Object.assign(new Error(`No IPv${String(family)} address for ${hostname}`), {
            code: 'ENOTFOUND',
          }),
          '',
          0,
        );
        return;
      }

      if (lookupOptions.all) callback(null, wanted);
      else callback(null, first.address, first.family);
    });
  };
}

function parseUrl(value: string, base?: URL): URL {
  try {
    return new URL(value, base);
  } catch {
    throw new AppError('BLOCKED_URL', 'Invalid URL');
  }
}

/** A URL or address rejection on a redirect hop is reported as BLOCKED_REDIRECT. */
function asRedirectError(err: unknown): unknown {
  const appError = findAppError(err);
  if (appError && (appError.code === 'BLOCKED_URL' || appError.code === 'BLOCKED_ADDRESS')) {
    return new AppError('BLOCKED_REDIRECT', `Redirect blocked: ${appError.message}`, undefined, {
      cause: appError,
    });
  }
  return err;
}

/** Maps any failure to an AppError with a SafeHttpErrorCode. */
function classifyError(err: unknown, signal: AbortSignal, afterRedirect: boolean): AppError {
  if (signal.aborted) {
    return new AppError('TIMEOUT', 'The request timed out', undefined, { cause: err });
  }
  const appError = findAppError(err);
  if (appError) {
    // A DNS-level block discovered while connecting to a redirect target.
    return afterRedirect && appError.code === 'BLOCKED_ADDRESS'
      ? (asRedirectError(appError) as AppError)
      : appError;
  }
  const cause = err as NodeJS.ErrnoException | undefined;
  return new AppError(
    'NETWORK_ERROR',
    'The request failed',
    { cause: cause?.code ?? 'UNKNOWN' },
    {
      cause: err,
    },
  );
}

type ResponseBody = Dispatcher.ResponseData['body'];

/** Streams the body, aborting as soon as it exceeds the limit. */
async function readBody(
  body: ResponseBody,
  contentLength: string | undefined,
  maxBytes: number,
): Promise<Buffer> {
  const tooLarge = () =>
    new AppError('BODY_TOO_LARGE', `The response is larger than ${maxBytes} bytes`, { maxBytes });

  if (contentLength !== undefined && Number(contentLength) > maxBytes) {
    abortBody(body);
    throw tooLarge();
  }

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxBytes) {
      abortBody(body);
      throw tooLarge();
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

/**
 * Stops downloading a body we no longer want. Destroying an undici body emits an
 * "aborted" error event. Because we caused it on purpose, a no-op listener is attached
 * first. Without one, the event would be an uncaught exception and crash the process.
 */
function abortBody(body: ResponseBody): void {
  body.on('error', () => {});
  body.destroy();
}

function normalizeHeaders(
  headers: Record<string, string | string[] | undefined>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    result[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
  }
  return result;
}
