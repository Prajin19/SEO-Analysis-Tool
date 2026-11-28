import { describe, expect, it } from 'vitest';
import { analyzeFetchPerf } from '../../src/scanner/analyzers/perf.js';

describe('analyzeFetchPerf', () => {
  it('reports basic page-fetch performance, rounding times to whole milliseconds', () => {
    expect(
      analyzeFetchPerf({
        status: 200,
        headers: {},
        ttfbMs: 123.6,
        totalMs: 456.2,
        htmlBytes: 20480,
        redirects: 1,
      }),
    ).toEqual({ status: 200, ttfbMs: 124, totalMs: 456, htmlBytes: 20480, redirects: 1 });
  });

  it('is deterministic: the same input always gives the same output', () => {
    const info = { status: 301, headers: {}, ttfbMs: 10, totalMs: 20, htmlBytes: 0, redirects: 0 };
    expect(analyzeFetchPerf(info)).toEqual(analyzeFetchPerf(info));
  });
});
