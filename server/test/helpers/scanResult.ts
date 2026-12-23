import type { ScanResult } from '@seo/shared';

/**
 * Realistic scan results for report tests. `perfectResult()` passes every check;
 * `resultWithIssues()` has one failure (a broken link) and one warning (an image without alt).
 */
export function perfectResult(): ScanResult {
  return {
    url: 'https://example.com/',
    title: { text: 'A good title that is about forty characters', length: 43, count: 1 },
    metaDescription: { text: 'A'.repeat(120), length: 120, count: 1 },
    document: {
      lang: 'en',
      viewport: 'width=device-width, initial-scale=1',
      baseHref: null,
      robots: { noindex: false, nofollow: false, directives: [], sources: [] },
    },
    headings: {
      total: 2,
      h1Count: 1,
      h1Texts: ['Welcome'],
      levels: [1, 2],
      skips: [],
      emptyCount: 0,
    },
    canonical: {
      count: 1,
      href: 'https://example.com/',
      resolved: 'https://example.com/',
      isAbsolute: true,
      sameHost: true,
    },
    images: { total: 2, missingAlt: 0, emptyAlt: 0, withAlt: 2, missingAltExamples: [] },
    links: {
      total: 3,
      internal: 2,
      external: 1,
      nofollow: 0,
      samePage: 0,
      nonHttp: 0,
      invalid: 0,
      candidates: [],
    },
    fetchPerf: { status: 200, ttfbMs: 250, totalMs: 400, htmlBytes: 12_345, redirects: 0 },
    linkChecks: { checked: 3, ok: 3, broken: [], redirected: [], unverified: [] },
  };
}

export function resultWithIssues(): ScanResult {
  const result = perfectResult();
  return {
    ...result,
    images: {
      total: 2,
      missingAlt: 1,
      emptyAlt: 0,
      withAlt: 1,
      missingAltExamples: ['https://example.com/a.png'],
    },
    linkChecks: {
      checked: 3,
      ok: 2,
      broken: [{ url: 'https://example.com/gone', status: 404 }],
      redirected: [],
      unverified: [],
    },
  };
}
