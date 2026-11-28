import { ScanMetricsSchema, type ScanMetrics } from '@seo/shared';
import { analyzeCanonical } from './analyzers/canonical.js';
import { analyzeHeadings } from './analyzers/headings.js';
import { analyzeImages } from './analyzers/images.js';
import { analyzeLinks } from './analyzers/links.js';
import { analyzeDocument, analyzeMetaDescription } from './analyzers/meta.js';
import { analyzeFetchPerf } from './analyzers/perf.js';
import { analyzeTitle } from './analyzers/title.js';
import { createAnalyzerContext } from './context.js';
import type { PageInput } from './types.js';

/**
 * Turns one page's HTML into deterministic SEO measurements.
 *
 * - Pure: no network, database or clock access, so the same input always gives the same output.
 * - Parses the HTML exactly once and shares the parsed document with every analyzer.
 * - Validates the combined result against the shared Zod schema. A failure here means an
 *   analyzer bug (e.g. a list over its cap), so it throws rather than storing bad data.
 *
 * The scan pipeline (a later milestone) calls this after fetching the page.
 */
export function analyzePage(input: PageInput): ScanMetrics {
  const ctx = createAnalyzerContext(input.html, input.finalUrl, input.fetchInfo.headers);

  return ScanMetricsSchema.parse({
    url: ctx.pageUrl.href,
    title: analyzeTitle(ctx),
    metaDescription: analyzeMetaDescription(ctx),
    document: analyzeDocument(ctx),
    headings: analyzeHeadings(ctx),
    canonical: analyzeCanonical(ctx),
    images: analyzeImages(ctx),
    links: analyzeLinks(ctx),
    fetchPerf: analyzeFetchPerf(input.fetchInfo),
  });
}
