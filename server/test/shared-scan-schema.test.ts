import { METRIC_LIMITS, ScanMetricsSchema, type ScanMetrics } from '@seo/shared';
import { describe, expect, it } from 'vitest';

function validMetrics(): ScanMetrics {
  return {
    url: 'https://example.com/',
    title: { text: 'Example', length: 7, count: 1 },
    metaDescription: { text: null, length: 0, count: 0 },
    document: {
      lang: 'en',
      viewport: 'width=device-width, initial-scale=1',
      baseHref: null,
      robots: { noindex: false, nofollow: false, directives: [], sources: [] },
    },
    headings: { total: 1, h1Count: 1, h1Texts: ['Example'], levels: [1], skips: [], emptyCount: 0 },
    canonical: {
      count: 1,
      href: 'https://example.com/',
      resolved: 'https://example.com/',
      isAbsolute: true,
      sameHost: true,
    },
    images: { total: 0, missingAlt: 0, emptyAlt: 0, withAlt: 0, missingAltExamples: [] },
    links: {
      total: 0,
      internal: 0,
      external: 0,
      nofollow: 0,
      samePage: 0,
      nonHttp: 0,
      invalid: 0,
      candidates: [],
    },
    fetchPerf: { status: 200, ttfbMs: 120, totalMs: 300, htmlBytes: 5120, redirects: 0 },
  };
}

describe('ScanMetricsSchema', () => {
  it('accepts a complete, valid metrics object', () => {
    expect(ScanMetricsSchema.safeParse(validMetrics()).success).toBe(true);
  });

  it('rejects negative counts', () => {
    const metrics = validMetrics();
    metrics.images.total = -1;
    expect(ScanMetricsSchema.safeParse(metrics).success).toBe(false);
  });

  it('rejects heading levels outside 1–6', () => {
    const metrics = validMetrics();
    metrics.headings.levels = [1, 7];
    expect(ScanMetricsSchema.safeParse(metrics).success).toBe(false);
  });

  it('enforces the link-candidate cap', () => {
    const metrics = validMetrics();
    metrics.links.candidates = Array.from(
      { length: METRIC_LIMITS.maxLinkCandidates + 1 },
      (_, i) => `https://example.com/${i}`,
    );
    expect(ScanMetricsSchema.safeParse(metrics).success).toBe(false);
  });

  it('rejects an object with a missing section', () => {
    const metrics: Partial<ScanMetrics> = validMetrics();
    delete metrics.links;
    expect(ScanMetricsSchema.safeParse(metrics).success).toBe(false);
  });
});
