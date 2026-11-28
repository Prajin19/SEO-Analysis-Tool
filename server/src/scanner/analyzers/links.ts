import type { LinkMetrics } from '@seo/shared';
import { codePointLength } from '../../lib/text.js';
import { siteHost } from '../context.js';
import { EXTRACTION_LIMITS } from '../thresholds.js';
import type { AnalyzerContext } from '../types.js';

/**
 * Extracts and classifies `<a href>` links. **No network access**: whether links are broken
 * is checked in a later milestone, through the SSRF-guarded HTTP client, using `candidates`.
 *
 * Classification of each href:
 * - empty or fragment-only ("#top") → `samePage`
 * - unparseable → `invalid`
 * - a scheme other than http(s) (mailto:, tel:, javascript:, data:, …) → `nonHttp`
 * - http(s), resolved against the document base → `internal` if its host matches the page
 *   host (ignoring a leading "www."), otherwise `external`
 */
export function analyzeLinks({ $, baseUrl, pageUrl }: AnalyzerContext): LinkMetrics {
  const pageSite = siteHost(pageUrl);
  const counts = {
    total: 0,
    internal: 0,
    external: 0,
    nofollow: 0,
    samePage: 0,
    nonHttp: 0,
    invalid: 0,
  };
  // Sets keep insertion order, so candidates stay in document order and are de-duplicated.
  const internalCandidates = new Set<string>();
  const externalCandidates = new Set<string>();

  for (const el of $('a[href]').toArray()) {
    counts.total++;
    const href = ($(el).attr('href') ?? '').trim();

    if (href === '' || href.startsWith('#')) {
      counts.samePage++;
      continue;
    }

    let url: URL;
    try {
      url = new URL(href, baseUrl);
    } catch {
      counts.invalid++;
      continue;
    }

    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      counts.nonHttp++;
      continue;
    }

    const isInternal = siteHost(url) === pageSite;
    if (isInternal) counts.internal++;
    else counts.external++;

    if (($(el).attr('rel') ?? '').toLowerCase().split(/\s+/).includes('nofollow')) {
      counts.nofollow++;
    }

    url.hash = '';
    // Overlong URLs are left out of the candidates: truncating a URL would change what it
    // points to.
    if (codePointLength(url.href) <= EXTRACTION_LIMITS.maxUrlLength) {
      (isInternal ? internalCandidates : externalCandidates).add(url.href);
    }
  }

  const candidates = [...internalCandidates, ...externalCandidates].slice(
    0,
    EXTRACTION_LIMITS.maxLinkCandidates,
  );
  return { ...counts, candidates };
}
