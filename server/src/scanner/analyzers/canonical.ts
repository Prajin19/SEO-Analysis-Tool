import type { CanonicalMetrics } from '@seo/shared';
import { truncateCodePoints } from '../../lib/text.js';
import { resolveHttpUrl } from '../context.js';
import { EXTRACTION_LIMITS } from '../thresholds.js';
import type { AnalyzerContext } from '../types.js';

/** Matches a URL that starts with a scheme ("https:", "ftp:", …), i.e. a truly absolute URL. */
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * Measures `<link rel="canonical">`.
 *
 * - `rel` is a space-separated, case-insensitive token list, so `rel="Canonical"` and
 *   `rel="canonical alternate"` both count.
 * - The href is resolved against the document base (`<base href>` if present).
 * - `sameHost` compares exact hostnames. Pointing the canonical from www to the bare domain
 *   (or back) is a deliberate signal, so www is *not* ignored here, unlike link classification.
 */
export function analyzeCanonical({ $, baseUrl, pageUrl }: AnalyzerContext): CanonicalMetrics {
  const canonicals = $('link[rel]')
    .toArray()
    .filter((el) => ($(el).attr('rel') ?? '').toLowerCase().split(/\s+/).includes('canonical'));

  const first = canonicals[0];
  const rawHref = first ? $(first).attr('href') : undefined;
  if (rawHref === undefined) {
    return {
      count: canonicals.length,
      href: null,
      resolved: null,
      isAbsolute: null,
      sameHost: null,
    };
  }

  const href = rawHref.trim();
  const resolved = resolveHttpUrl(href, baseUrl);
  return {
    count: canonicals.length,
    href: truncateCodePoints(href, EXTRACTION_LIMITS.maxUrlLength),
    resolved: resolved ? truncateCodePoints(resolved.href, EXTRACTION_LIMITS.maxUrlLength) : null,
    isAbsolute: HAS_SCHEME.test(href),
    sameHost: resolved ? resolved.hostname.toLowerCase() === pageUrl.hostname.toLowerCase() : null,
  };
}
