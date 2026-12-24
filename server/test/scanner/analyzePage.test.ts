import { readFileSync } from 'node:fs';
import { ScanMetricsSchema } from '@seo/shared';
import { describe, expect, it } from 'vitest';
import { analyzePage } from '../../src/scanner/analyzePage.js';
import type { FetchInfo } from '../../src/scanner/types.js';

const fixture = (name: string) =>
  readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');

const fetchInfo = (overrides: Partial<FetchInfo> = {}): FetchInfo => ({
  status: 200,
  headers: {},
  ttfbMs: 180.4,
  totalMs: 420.6,
  htmlBytes: 3200,
  redirects: 0,
  ...overrides,
});

describe('analyzePage: good fixture', () => {
  const metrics = analyzePage({
    html: fixture('good-page.html'),
    finalUrl: 'https://www.example.com/wallets',
    fetchInfo: fetchInfo(),
  });

  it('produces output that matches the shared schema', () => {
    expect(ScanMetricsSchema.safeParse(metrics).success).toBe(true);
  });

  it('measures every section', () => {
    expect(metrics).toEqual({
      url: 'https://www.example.com/wallets',
      title: { text: 'Handmade Leather Wallets | Example Leather Co.', length: 46, count: 1 },
      metaDescription: {
        text: 'Shop slim, handmade leather wallets crafted in Chennai. Free shipping across India and a two-year warranty on every wallet.',
        length: 123,
        count: 1,
      },
      document: {
        lang: 'en',
        viewport: 'width=device-width, initial-scale=1',
        baseHref: null,
        robots: {
          noindex: false,
          nofollow: false,
          directives: [],
          sources: [],
          noindexSources: [],
        },
      },
      headings: {
        total: 4,
        h1Count: 1,
        h1Texts: ['Handmade leather wallets'],
        levels: [1, 2, 3, 2],
        skips: [],
        emptyCount: 0,
      },
      canonical: {
        count: 1,
        href: 'https://www.example.com/wallets',
        resolved: 'https://www.example.com/wallets',
        isAbsolute: true,
        sameHost: true,
      },
      images: { total: 3, missingAlt: 0, emptyAlt: 1, withAlt: 2, missingAltExamples: [] },
      links: {
        total: 8,
        internal: 5,
        external: 1,
        nofollow: 0,
        samePage: 1,
        nonHttp: 1,
        invalid: 0,
        candidates: [
          'https://www.example.com/',
          'https://www.example.com/wallets',
          'https://www.example.com/belts',
          'https://www.example.com/about',
          'https://www.example.com/guides/leather-care',
          'https://www.indiapost.gov.in/',
        ],
      },
      fetchPerf: { status: 200, ttfbMs: 180, totalMs: 421, htmlBytes: 3200, redirects: 0 },
    });
  });
});

describe('analyzePage: bad fixture (malformed, with every problem)', () => {
  const metrics = analyzePage({
    html: fixture('bad-page.html'),
    finalUrl: 'https://www.example.com/',
    fetchInfo: fetchInfo({ status: 200, redirects: 2, headers: { 'x-robots-tag': 'noarchive' } }),
  });

  it('still produces schema-valid output from malformed HTML', () => {
    expect(ScanMetricsSchema.safeParse(metrics).success).toBe(true);
  });

  it('measures duplicate titles and ignores the SVG title', () => {
    expect(metrics.title).toEqual({ text: 'Home', length: 4, count: 2 });
  });

  it('measures a missing description, lang and viewport', () => {
    expect(metrics.metaDescription).toEqual({ text: null, length: 0, count: 0 });
    expect(metrics.document.lang).toBeNull();
    expect(metrics.document.viewport).toBeNull();
  });

  it('combines robots directives from meta and header', () => {
    expect(metrics.document.robots).toEqual({
      noindex: true,
      nofollow: true,
      directives: ['noindex', 'nofollow', 'noarchive'],
      sources: ['meta', 'x-robots-tag'],
      noindexSources: ['meta'],
    });
  });

  it('reports the <base href> and resolves the relative canonical against it', () => {
    expect(metrics.document.baseHref).toBe('https://static.example.net/site/');
    expect(metrics.canonical).toEqual({
      count: 2,
      href: 'page.html',
      resolved: 'https://static.example.net/site/page.html',
      isAbsolute: false,
      sameHost: false,
    });
  });

  it('measures multiple H1s, skips and empty headings', () => {
    expect(metrics.headings).toMatchObject({
      total: 5,
      h1Count: 2,
      levels: [1, 1, 3, 2, 5],
      skips: [
        { from: 1, to: 3 },
        { from: 2, to: 5 },
      ],
      emptyCount: 1,
    });
  });

  it('separates missing alt from empty alt and resolves examples against <base>', () => {
    expect(metrics.images).toEqual({
      total: 3,
      missingAlt: 2,
      emptyAlt: 1,
      withAlt: 0,
      missingAltExamples: [
        'https://static.example.net/site/hero.jpg',
        'https://static.example.net/site/banner.jpg',
      ],
    });
  });

  it('classifies links, resolving relative ones against <base>', () => {
    expect(metrics.links).toEqual({
      total: 7,
      internal: 1,
      external: 2,
      nofollow: 1,
      samePage: 1,
      nonHttp: 2,
      invalid: 1,
      candidates: [
        'https://www.example.com/contact',
        'https://static.example.net/site/products',
        'https://other-site.com/partner',
      ],
    });
  });

  it('passes fetch performance through', () => {
    expect(metrics.fetchPerf).toEqual({
      status: 200,
      ttfbMs: 180,
      totalMs: 421,
      htmlBytes: 3200,
      redirects: 2,
    });
  });
});

describe('analyzePage: edge cases', () => {
  it('handles an empty document', () => {
    const metrics = analyzePage({
      html: '',
      finalUrl: 'https://example.com/',
      fetchInfo: fetchInfo(),
    });
    expect(ScanMetricsSchema.safeParse(metrics).success).toBe(true);
    expect(metrics.title.count).toBe(0);
    expect(metrics.links.total).toBe(0);
  });

  it('handles non-HTML text without throwing', () => {
    const metrics = analyzePage({
      html: '{"not": "html"}',
      finalUrl: 'https://example.com/api',
      fetchInfo: fetchInfo(),
    });
    expect(metrics.headings.total).toBe(0);
  });

  it('is deterministic: the same input gives identical output', () => {
    const input = {
      html: fixture('bad-page.html'),
      finalUrl: 'https://www.example.com/',
      fetchInfo: fetchInfo(),
    };
    expect(analyzePage(input)).toEqual(analyzePage(input));
  });

  it('rejects an invalid finalUrl (a caller bug, not a page problem)', () => {
    expect(() =>
      analyzePage({ html: '<p>x</p>', finalUrl: 'not a url', fetchInfo: fetchInfo() }),
    ).toThrow(/absolute http/);
  });
});
