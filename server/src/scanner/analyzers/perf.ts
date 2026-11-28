import type { FetchPerfMetrics } from '@seo/shared';
import type { FetchInfo } from '../types.js';

/**
 * Basic page-fetch performance: how fast *our server* received the HTML, and how big it was.
 * These are NOT Core Web Vitals (LCP/INP/CLS need a real browser rendering the page) and
 * don't represent what users experience. Times are rounded to whole milliseconds.
 */
export function analyzeFetchPerf(fetchInfo: FetchInfo): FetchPerfMetrics {
  return {
    status: fetchInfo.status,
    ttfbMs: Math.round(fetchInfo.ttfbMs),
    totalMs: Math.round(fetchInfo.totalMs),
    htmlBytes: fetchInfo.htmlBytes,
    redirects: fetchInfo.redirects,
  };
}
