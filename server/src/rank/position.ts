import { siteHost } from '../scanner/context.js';
import type { OrganicResult } from './serperClient.js';

/**
 * Finds where a domain ranks in a list of organic search results.
 *
 * A result matches when its host is the target domain or a subdomain of it, ignoring a
 * leading `www.` on both sides (the same rule the link analyzer uses, via `siteHost()`).
 * So for `example.com`: `www.example.com` and `blog.example.com` match, but
 * `notexample.com` and `example.com.evil.net` don't.
 *
 * The first match wins: that is the domain's ranking. No match (or a malformed link) means
 * "not in the results we fetched", reported as null rather than a made-up position.
 */

export interface RankMatch {
  position: number;
  url: string;
}

/** Lowercase, without `www.` and a trailing dot: the form domains are compared in. */
export function normalizeDomain(domain: string): string {
  const host = domain.trim().toLowerCase().replace(/\.$/, '');
  return host.startsWith('www.') ? host.slice(4) : host;
}

export function hostMatchesDomain(host: string, domain: string): boolean {
  const target = normalizeDomain(domain);
  const candidate = normalizeDomain(host);
  return target !== '' && (candidate === target || candidate.endsWith(`.${target}`));
}

export function findPosition(
  organic: readonly OrganicResult[],
  targetDomain: string,
): RankMatch | null {
  for (const result of organic) {
    let url: URL;
    try {
      url = new URL(result.link);
    } catch {
      continue;
    }
    if (hostMatchesDomain(siteHost(url), targetDomain)) {
      return { position: result.position, url: result.link };
    }
  }
  return null;
}
