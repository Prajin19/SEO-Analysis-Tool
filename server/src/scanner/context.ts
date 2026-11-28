import { load } from 'cheerio';
import type { AnalyzerContext } from './types.js';

/**
 * Parses the HTML once and prepares the shared, read-only context for all analyzers.
 *
 * @throws Error if `finalUrl` isn't an absolute http(s) URL. That would be a bug in the
 * caller (the fetch step always supplies one), not a property of the page.
 */
export function createAnalyzerContext(
  html: string,
  finalUrl: string,
  headers: Readonly<Record<string, string>> = {},
): AnalyzerContext {
  const pageUrl = parseHttpUrl(finalUrl);
  if (!pageUrl) {
    throw new Error(`finalUrl must be an absolute http(s) URL, got: ${finalUrl.slice(0, 200)}`);
  }

  const $ = load(html);
  const base = resolveDocumentBase($('base[href]').first().attr('href'), pageUrl);

  return {
    $,
    pageUrl,
    baseUrl: base ?? pageUrl,
    hasBaseElement: base !== null,
    headers,
  };
}

/**
 * Applies the HTML rule for `<base href>`: the first `<base>` with an href sets the document
 * base, resolved against the page URL. An unparseable or non-http(s) base (e.g.
 * `javascript:`) is ignored, as browsers ignore it.
 */
function resolveDocumentBase(href: string | undefined, pageUrl: URL): URL | null {
  if (href === undefined) return null;
  return resolveHttpUrl(href, pageUrl);
}

/** Parses an absolute URL and returns it only if it is http(s). */
export function parseHttpUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** Resolves a possibly-relative reference against a base and returns it only if it is http(s). */
export function resolveHttpUrl(reference: string, base: URL): URL | null {
  try {
    const url = new URL(reference.trim(), base);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** Host used for "same site" comparisons: lowercase, with one leading "www." removed. */
export function siteHost(url: URL): string {
  const host = url.hostname.toLowerCase();
  return host.startsWith('www.') ? host.slice(4) : host;
}
