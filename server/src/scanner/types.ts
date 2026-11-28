import type { CheerioAPI } from 'cheerio';

/**
 * What the fetch step (Milestone 2) knows about the HTTP response.
 * Milestone 1 only consumes it; tests construct it directly.
 */
export interface FetchInfo {
  /** HTTP status code of the final response. */
  status: number;
  /** Response headers with lowercase names, e.g. `{ 'x-robots-tag': 'noindex' }`. */
  headers: Readonly<Record<string, string>>;
  /** Time to first byte, in milliseconds. */
  ttfbMs: number;
  /** Total download time, in milliseconds. */
  totalMs: number;
  /** Size of the downloaded HTML body, in bytes. */
  htmlBytes: number;
  /** Number of redirects followed before the final response. */
  redirects: number;
}

/** Input to `analyzePage()`: the HTML plus where it came from. */
export interface PageInput {
  html: string;
  /** Absolute http(s) URL of the page after redirects. Used for host comparisons. */
  finalUrl: string;
  fetchInfo: FetchInfo;
}

/**
 * Everything an analyzer needs, prepared once per page by `createAnalyzerContext()`.
 * The HTML is parsed exactly once, and every analyzer reads from the same `$`.
 * Analyzers must treat the context as read-only.
 */
export interface AnalyzerContext {
  /** The parsed document (Cheerio's jQuery-like API). */
  readonly $: CheerioAPI;
  /** The page's own URL, used for host comparisons (internal vs external, same-host canonical). */
  readonly pageUrl: URL;
  /**
   * The effective base URL for resolving relative URLs: the document's `<base href>` if it
   * has a usable one, otherwise the page URL. This is the same rule browsers follow.
   */
  readonly baseUrl: URL;
  /** True when `baseUrl` comes from a `<base href>` element. */
  readonly hasBaseElement: boolean;
  /** Response headers (lowercase names), for header-based measurements like X-Robots-Tag. */
  readonly headers: Readonly<Record<string, string>>;
}
