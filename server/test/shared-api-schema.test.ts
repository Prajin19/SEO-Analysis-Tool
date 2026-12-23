import { readFileSync } from 'node:fs';
import {
  ApiErrorSchema,
  CreateKeywordRequestSchema,
  CreateScanRequestSchema,
  isIsoCountryCode,
  ISO_COUNTRY_CODES,
  MAX_URL_LENGTH,
  RankingHistoryQuerySchema,
  SCAN_LIST_LIMITS,
  ScanListResponseSchema,
  ScanSchema,
  ScanSummarySchema,
  type Scan,
  type ScanResult,
} from '@seo/shared';
import { describe, expect, it } from 'vitest';
import { analyzePage } from '../src/scanner/analyzePage.js';

// A realistic ScanResult: the real M1 analyzers on the good fixture, with no links checked.
const result: ScanResult = {
  ...analyzePage({
    html: readFileSync(new URL('./fixtures/good-page.html', import.meta.url), 'utf8'),
    finalUrl: 'https://www.example.com/wallets',
    fetchInfo: {
      status: 200,
      headers: {},
      ttfbMs: 100,
      totalMs: 200,
      htmlBytes: 3200,
      redirects: 0,
    },
  }),
  linkChecks: { checked: 0, ok: 0, broken: [], redirected: [], unverified: [] },
};

const T0 = '2026-11-28T10:00:00.000Z';
const T1 = '2026-11-28T10:00:04.000Z';

function scan(overrides: Partial<Scan> = {}): Scan {
  return {
    id: '665f1c2e9b1d4a0012345678',
    url: 'https://www.example.com/wallets',
    hostname: 'www.example.com',
    scanStatus: 'completed',
    scanError: null,
    reportStatus: null,
    createdAt: T0,
    startedAt: T0,
    completedAt: T1,
    result,
    report: null,
    ...overrides,
  };
}

describe('CreateScanRequestSchema', () => {
  it('accepts an absolute http(s) URL and trims whitespace', () => {
    expect(CreateScanRequestSchema.parse({ url: '  https://example.com/page  ' })).toEqual({
      url: 'https://example.com/page',
    });
    expect(CreateScanRequestSchema.safeParse({ url: 'http://example.com' }).success).toBe(true);
  });

  it.each([
    [{}, 'missing url'],
    [{ url: 42 }, 'non-string url'],
    [{ url: '' }, 'empty url'],
    [{ url: '   ' }, 'whitespace-only url'],
    [{ url: 'example.com' }, 'no scheme'],
    [{ url: '/relative/path' }, 'relative URL'],
    [{ url: 'ftp://example.com/' }, 'non-http scheme'],
    [{ url: 'javascript:alert(1)' }, 'javascript: URL'],
    [null, 'null body'],
  ])('rejects %j (%s)', (body, _reason) => {
    expect(CreateScanRequestSchema.safeParse(body).success).toBe(false);
  });

  it(`accepts exactly ${MAX_URL_LENGTH} characters and rejects one more`, () => {
    const prefix = 'https://example.com/';
    const atLimit = prefix + 'a'.repeat(MAX_URL_LENGTH - prefix.length);
    expect(CreateScanRequestSchema.safeParse({ url: atLimit }).success).toBe(true);
    expect(CreateScanRequestSchema.safeParse({ url: `${atLimit}a` }).success).toBe(false);
  });
});

describe('ScanSchema', () => {
  it('accepts a completed scan with reportStatus null (no report until Milestone 6)', () => {
    expect(ScanSchema.safeParse(scan()).success).toBe(true);
  });

  it('still accepts the future report statuses', () => {
    expect(ScanSchema.safeParse(scan({ reportStatus: 'pending' })).success).toBe(true);
  });

  it('accepts a failed scan with an error and no result', () => {
    const failed = scan({
      scanStatus: 'failed',
      result: null,
      scanError: { code: 'BLOCKED_ADDRESS', message: 'The URL points to a non-public address' },
    });
    expect(ScanSchema.safeParse(failed).success).toBe(true);
  });

  it('accepts a running scan with no result, error or completion time', () => {
    const running = scan({ scanStatus: 'running', result: null, completedAt: null });
    expect(ScanSchema.safeParse(running).success).toBe(true);
  });

  it.each([
    ['completed without a result', { result: null }],
    ['completed with an error', { scanError: { code: 'X', message: 'y' } }],
    ['completed without completedAt', { completedAt: null }],
    ['failed without an error', { scanStatus: 'failed' as const, result: null }],
    [
      'failed with a result',
      { scanStatus: 'failed' as const, scanError: { code: 'X', message: 'y' } },
    ],
    ['running with a result', { scanStatus: 'running' as const, completedAt: null }],
  ])('rejects inconsistent fields: %s', (_label, overrides) => {
    expect(ScanSchema.safeParse(scan(overrides)).success).toBe(false);
  });

  it.each([
    ['an unknown status', { scanStatus: 'done' as never }],
    ['an unknown report status', { reportStatus: 'ready' as never }],
    ['a malformed id', { id: 'not-an-id' }],
    ['a non-ISO date', { createdAt: '28/11/2026' }],
  ])('rejects %s', (_label, overrides) => {
    expect(ScanSchema.safeParse(scan(overrides)).success).toBe(false);
  });
});

describe('ScanSummarySchema', () => {
  it('drops the result, so history lists stay small', () => {
    const summary = ScanSummarySchema.parse(scan());
    expect(summary).not.toHaveProperty('result');
    expect(summary.id).toBe('665f1c2e9b1d4a0012345678');
  });
});

describe('ScanListResponseSchema', () => {
  const summary = ScanSummarySchema.parse(scan());

  it('accepts a page with or without a next cursor', () => {
    expect(ScanListResponseSchema.safeParse({ items: [summary], nextCursor: null }).success).toBe(
      true,
    );
    expect(
      ScanListResponseSchema.safeParse({ items: [summary], nextCursor: summary.id }).success,
    ).toBe(true);
  });

  it(`rejects more than ${SCAN_LIST_LIMITS.max} items`, () => {
    const items = Array.from({ length: SCAN_LIST_LIMITS.max + 1 }, () => summary);
    expect(ScanListResponseSchema.safeParse({ items, nextCursor: null }).success).toBe(false);
  });
});

describe('ApiErrorSchema', () => {
  it('accepts the shared error shape, with optional details', () => {
    expect(
      ApiErrorSchema.safeParse({ error: { code: 'NOT_FOUND', message: 'Scan not found' } }).success,
    ).toBe(true);
    expect(
      ApiErrorSchema.safeParse({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid body', details: { field: 'url' } },
      }).success,
    ).toBe(true);
  });

  it('rejects an error without a code', () => {
    expect(ApiErrorSchema.safeParse({ error: { message: 'oops' } }).success).toBe(false);
  });
});

describe('ISO 3166-1 alpha-2 country codes', () => {
  it('lists exactly the 249 officially assigned codes, all lowercase and unique', () => {
    expect(ISO_COUNTRY_CODES.size).toBe(249);
    for (const code of ISO_COUNTRY_CODES) expect(code).toMatch(/^[a-z]{2}$/);
  });

  it('every listed code is a region the runtime knows by name (a cross-check for typos)', () => {
    const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
    for (const code of ISO_COUNTRY_CODES) {
      expect(names.of(code.toUpperCase()), code).toBeTruthy();
    }
  });

  it.each(['us', 'gb', 'de', 'in', 'jp', 'br', 'au'])('accepts %s', (code) => {
    expect(isIsoCountryCode(code)).toBe(true);
  });

  it.each(['uk', 'zz', 'xx', 'eu', 'US', 'usa', ''])('rejects %j', (code) => {
    expect(isIsoCountryCode(code)).toBe(false);
  });
});

describe('CreateKeywordRequestSchema / RankingHistoryQuerySchema', () => {
  it('normalizes a keyword request', () => {
    expect(
      CreateKeywordRequestSchema.parse({ term: ' Shoes ', targetDomain: 'Example.COM.' }),
    ).toEqual({ term: 'Shoes', targetDomain: 'example.com', country: 'us' });
  });

  it('accepts punycode hostnames and rejects Unicode ones', () => {
    expect(
      CreateKeywordRequestSchema.safeParse({ term: 'x', targetDomain: 'xn--mnchen-3ya.de' })
        .success,
    ).toBe(true);
    expect(
      CreateKeywordRequestSchema.safeParse({ term: 'x', targetDomain: 'münchen.de' }).success,
    ).toBe(false);
  });

  it('accepts an empty history query and inclusive equal bounds', () => {
    expect(RankingHistoryQuerySchema.parse({})).toEqual({});
    const at = '2026-11-29T06:00:00.000Z';
    expect(RankingHistoryQuerySchema.safeParse({ from: at, to: at }).success).toBe(true);
  });
});
