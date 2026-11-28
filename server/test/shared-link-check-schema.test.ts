import { LinkCheckResultsSchema, ScanMetricsSchema, ScanResultSchema } from '@seo/shared';
import { describe, expect, it } from 'vitest';

const empty = { checked: 0, ok: 0, broken: [], redirected: [], unverified: [] };

describe('LinkCheckResultsSchema', () => {
  it('accepts results where every checked link is in exactly one category', () => {
    expect(
      LinkCheckResultsSchema.safeParse({
        checked: 4,
        ok: 1,
        broken: [{ url: 'https://a.test/x', status: 404 }],
        redirected: [{ url: 'https://a.test/old', finalUrl: 'https://a.test/new', status: 200 }],
        unverified: [{ url: 'https://a.test/y', reason: 'TIMEOUT', status: null }],
      }).success,
    ).toBe(true);
  });

  it('rejects counts that do not add up', () => {
    expect(LinkCheckResultsSchema.safeParse({ ...empty, checked: 2, ok: 1 }).success).toBe(false);
  });

  it('only allows 404 and 410 as broken statuses', () => {
    const result = { ...empty, checked: 1, broken: [{ url: 'https://a.test/', status: 500 }] };
    expect(LinkCheckResultsSchema.safeParse(result).success).toBe(false);
  });

  it('rejects an unknown unverified reason', () => {
    const result = {
      ...empty,
      checked: 1,
      unverified: [{ url: 'https://a.test/', reason: 'MAYBE', status: null }],
    };
    expect(LinkCheckResultsSchema.safeParse(result).success).toBe(false);
  });
});

describe('ScanResultSchema', () => {
  it('is ScanMetrics plus a required linkChecks section', () => {
    expect(Object.keys(ScanResultSchema.shape)).toEqual([
      ...Object.keys(ScanMetricsSchema.shape),
      'linkChecks',
    ]);
  });
});
