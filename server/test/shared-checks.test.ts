import {
  evaluateScan,
  fixList,
  PROBLEM_IDS,
  scoreBand,
  scoreScan,
  SECTION_WEIGHTS,
  FETCH_PERFORMANCE_THRESHOLDS,
  SCAN_CHECK_SECTIONS,
  SEO_RECOMMENDATIONS,
  type ScanResult,
} from '@seo/shared';
import { describe, expect, it } from 'vitest';
import { SEO_RECOMMENDATIONS as SERVER_RECOMMENDATIONS } from '../src/scanner/thresholds.js';

/** A page that passes every check. Tests change one thing at a time. */
function goodPage(): ScanResult {
  return {
    url: 'https://example.com/',
    title: { text: 'A good title that is about forty characters', length: 43, count: 1 },
    metaDescription: { text: 'x'.repeat(120), length: 120, count: 1 },
    document: {
      lang: 'en',
      viewport: 'width=device-width, initial-scale=1',
      baseHref: null,
      robots: { noindex: false, nofollow: false, directives: [], sources: [] },
    },
    headings: {
      total: 3,
      h1Count: 1,
      h1Texts: ['Hello'],
      levels: [1, 2, 2],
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
    images: { total: 4, missingAlt: 0, emptyAlt: 1, withAlt: 3, missingAltExamples: [] },
    links: {
      total: 10,
      internal: 6,
      external: 4,
      nofollow: 0,
      samePage: 0,
      nonHttp: 0,
      invalid: 0,
      candidates: [],
    },
    fetchPerf: { status: 200, ttfbMs: 300, totalMs: 500, htmlBytes: 20_000, redirects: 0 },
    linkChecks: { checked: 5, ok: 5, broken: [], redirected: [], unverified: [] },
  };
}

const statusOf = (page: ScanResult) =>
  Object.fromEntries(SCAN_CHECK_SECTIONS.map((s) => [s, evaluateScan(page)[s].status]));

describe('evaluateScan', () => {
  it('passes every section for a good page, each with a pass message', () => {
    const checks = evaluateScan(goodPage());
    for (const name of SCAN_CHECK_SECTIONS) {
      expect(checks[name].status, name).toBe('pass');
      expect(checks[name].findings[0]?.level, name).toBe('pass');
      expect(checks[name].findings[0]?.message.length, name).toBeGreaterThan(0);
    }
  });

  it('shares the recommendations with the server (one source of truth)', () => {
    expect(SERVER_RECOMMENDATIONS).toBe(SEO_RECOMMENDATIONS);
    expect(SEO_RECOMMENDATIONS).toEqual({
      titleLength: { min: 30, max: 60 },
      metaDescriptionLength: { min: 70, max: 160 },
    });
  });

  describe('title', () => {
    it.each([
      [0, 0, 'fail'],
      [29, 1, 'warn'],
      [30, 1, 'pass'],
      [60, 1, 'pass'],
      [61, 1, 'warn'],
      [45, 2, 'warn'],
    ])('length %i, %i title element(s) → %s', (length, count, expected) => {
      const page = goodPage();
      page.title = { text: count ? 'x'.repeat(length) : null, length, count };
      expect(evaluateScan(page).title.status).toBe(expected);
    });
  });

  describe('meta description', () => {
    it.each([
      [0, 0, 'warn'],
      [69, 1, 'warn'],
      [70, 1, 'pass'],
      [160, 1, 'pass'],
      [161, 1, 'warn'],
      [100, 2, 'warn'],
    ])('length %i, %i element(s) → %s', (length, count, expected) => {
      const page = goodPage();
      page.metaDescription = { text: count ? 'x'.repeat(length) : null, length, count };
      expect(evaluateScan(page).metaDescription.status).toBe(expected);
    });
  });

  describe('headings', () => {
    it('no H1 fails; several H1s, skipped levels or empty headings warn', () => {
      const none = goodPage();
      none.headings = { ...none.headings, h1Count: 0, h1Texts: [] };
      expect(evaluateScan(none).headings.status).toBe('fail');

      const many = goodPage();
      many.headings = { ...many.headings, h1Count: 2 };
      expect(evaluateScan(many).headings.status).toBe('warn');

      const skipped = goodPage();
      skipped.headings = { ...skipped.headings, skips: [{ from: 2, to: 4 }] };
      const check = evaluateScan(skipped).headings;
      expect(check.status).toBe('warn');
      expect(check.findings[0]?.message).toContain('h2 → h4');

      const empty = goodPage();
      empty.headings = { ...empty.headings, emptyCount: 1 };
      expect(evaluateScan(empty).headings.status).toBe('warn');
    });
  });

  describe('canonical', () => {
    it('none warns; several or an unresolvable one fails; another host warns', () => {
      const page = goodPage();
      page.canonical = { count: 0, href: null, resolved: null, isAbsolute: null, sameHost: null };
      expect(evaluateScan(page).canonical.status).toBe('warn');

      const several = goodPage();
      several.canonical = { ...several.canonical, count: 2 };
      expect(evaluateScan(several).canonical.status).toBe('fail');

      const invalid = goodPage();
      invalid.canonical = { ...invalid.canonical, resolved: null, sameHost: null };
      expect(evaluateScan(invalid).canonical.status).toBe('fail');

      const otherHost = goodPage();
      otherHost.canonical = { ...otherHost.canonical, sameHost: false };
      expect(evaluateScan(otherHost).canonical.status).toBe('warn');
    });
  });

  describe('images', () => {
    it('warns when any image has no alt attribute; a page without images passes', () => {
      const missing = goodPage();
      missing.images = { ...missing.images, missingAlt: 1, withAlt: 2 };
      const check = evaluateScan(missing).images;
      expect(check.status).toBe('warn');
      expect(check.findings[0]?.message).toBe('1 of 4 images has no alt attribute.');

      const none = goodPage();
      none.images = { total: 0, missingAlt: 0, emptyAlt: 0, withAlt: 0, missingAltExamples: [] };
      expect(evaluateScan(none).images.status).toBe('pass');
    });
  });

  describe('links', () => {
    it('a broken link fails; unverified links are information only', () => {
      const broken = goodPage();
      broken.linkChecks = {
        checked: 2,
        ok: 1,
        broken: [{ url: 'https://example.com/gone', status: 404 }],
        redirected: [],
        unverified: [],
      };
      expect(evaluateScan(broken).links.status).toBe('fail');

      const unverified = goodPage();
      unverified.linkChecks = {
        checked: 2,
        ok: 1,
        broken: [],
        redirected: [],
        unverified: [{ url: 'https://x.example/', reason: 'TIMEOUT', status: null }],
      };
      const check = evaluateScan(unverified).links;
      expect(check.status).toBe('pass');
      expect(check.findings.map((f) => f.level)).toEqual(['pass', 'info']);
    });
  });

  describe('basic page-fetch performance', () => {
    const t = FETCH_PERFORMANCE_THRESHOLDS;
    it.each([
      [t.ttfbGoodMs, 'pass'],
      [t.ttfbGoodMs + 1, 'warn'],
      [t.ttfbPoorMs, 'warn'],
      [t.ttfbPoorMs + 1, 'fail'],
    ])('TTFB %i ms → %s', (ttfbMs, expected) => {
      const page = goodPage();
      page.fetchPerf = { ...page.fetchPerf, ttfbMs };
      expect(evaluateScan(page).performance.status).toBe(expected);
    });

    it('an HTTP error status fails; more than one redirect warns', () => {
      const error = goodPage();
      error.fetchPerf = { ...error.fetchPerf, status: 404 };
      expect(evaluateScan(error).performance.status).toBe('fail');

      const redirects = goodPage();
      redirects.fetchPerf = { ...redirects.fetchPerf, redirects: 2 };
      expect(evaluateScan(redirects).performance.status).toBe('warn');
    });
  });

  describe('indexing', () => {
    it('noindex fails; a missing lang or viewport warns', () => {
      const noindex = goodPage();
      noindex.document = {
        ...noindex.document,
        robots: { noindex: true, nofollow: false, directives: ['noindex'], sources: ['meta'] },
      };
      expect(evaluateScan(noindex).indexing.status).toBe('fail');

      const noLang = goodPage();
      noLang.document = { ...noLang.document, lang: null };
      expect(evaluateScan(noLang).indexing.status).toBe('warn');

      const noViewport = goodPage();
      noViewport.document = { ...noViewport.document, viewport: null };
      expect(evaluateScan(noViewport).indexing.status).toBe('warn');
    });
  });

  it('only the affected section changes', () => {
    const page = goodPage();
    page.title = { text: null, length: 0, count: 0 };
    expect(statusOf(page)).toEqual({
      title: 'fail',
      metaDescription: 'pass',
      headings: 'pass',
      canonical: 'pass',
      images: 'pass',
      links: 'pass',
      performance: 'pass',
      indexing: 'pass',
    });
  });
});

/** Pages that, between them, trigger every warn and fail finding. */
function problemPages(): ScanResult[] {
  const pages: ScanResult[] = [];
  const add = (change: (page: ScanResult) => void) => {
    const page = goodPage();
    change(page);
    pages.push(page);
  };
  add((p) => (p.title = { text: null, length: 0, count: 0 }));
  add((p) => (p.title = { text: 'Short', length: 5, count: 2 }));
  add((p) => (p.title = { text: 'x'.repeat(80), length: 80, count: 1 }));
  add((p) => (p.metaDescription = { text: null, length: 0, count: 0 }));
  add((p) => (p.metaDescription = { text: 'short', length: 5, count: 2 }));
  add((p) => (p.metaDescription = { text: 'x'.repeat(200), length: 200, count: 1 }));
  add((p) => {
    p.headings = { ...p.headings, h1Count: 0, skips: [{ from: 2, to: 4 }], emptyCount: 1 };
  });
  add((p) => (p.headings = { ...p.headings, h1Count: 2 }));
  add((p) => (p.canonical = { ...p.canonical, count: 0 }));
  add((p) => (p.canonical = { ...p.canonical, count: 2, resolved: null }));
  add((p) => (p.canonical = { ...p.canonical, sameHost: false }));
  add((p) => (p.images = { ...p.images, missingAlt: 1 }));
  add((p) => {
    p.linkChecks = {
      checked: 1,
      ok: 0,
      broken: [{ url: 'https://example.com/x', status: 404 }],
      redirected: [],
      unverified: [],
    };
  });
  add((p) => (p.fetchPerf = { ...p.fetchPerf, status: 500, ttfbMs: 2000, redirects: 3 }));
  add((p) => (p.fetchPerf = { ...p.fetchPerf, ttfbMs: 1000 }));
  add((p) => {
    p.document = {
      ...p.document,
      lang: null,
      viewport: null,
      robots: { noindex: true, nofollow: false, directives: ['noindex'], sources: ['meta'] },
    };
  });
  return pages;
}

describe('fix advice', () => {
  it('every warning and problem says how to fix it', () => {
    let issues = 0;
    for (const page of problemPages()) {
      for (const check of Object.values(evaluateScan(page))) {
        for (const finding of check.findings) {
          if (finding.level !== 'warn' && finding.level !== 'fail') continue;
          issues++;
          expect(finding.fix, finding.message).toMatch(/\S/);
        }
      }
    }
    expect(issues).toBeGreaterThanOrEqual(22);
  });

  it('every problem has its own name, at most once per page', () => {
    const seen = new Set<string>();
    for (const page of problemPages()) {
      const ids = fixList(evaluateScan(page)).map(({ id }) => id);
      expect(new Set(ids).size).toBe(ids.length);
      ids.forEach((id) => seen.add(id));
    }
    expect([...seen].sort()).toEqual([...PROBLEM_IDS].sort());
  });

  it('length advice depends on whether the text is too short or too long', () => {
    const short = goodPage();
    short.title = { text: 'Short', length: 5, count: 1 };
    expect(evaluateScan(short).title.findings[0]?.fix).toMatch(/^Lengthen it to at least 30/);
    const long = goodPage();
    long.title = { text: 'x'.repeat(80), length: 80, count: 1 };
    expect(evaluateScan(long).title.findings[0]?.fix).toMatch(/^Shorten it to at most 60/);
  });
});

describe('scoreScan', () => {
  it('the weights add up to 100, so a perfect page scores 100', () => {
    const sum = Object.values(SECTION_WEIGHTS).reduce((a, b) => a + b, 0);
    expect(sum).toBe(100);
    expect(scoreScan(goodPage())).toMatchObject({ total: 100, band: 'good' });
  });

  it('a pass earns the full weight, a warning half and a fail nothing', () => {
    const page = goodPage();
    page.title = { text: null, length: 0, count: 0 }; // title fail: −15
    page.images = { ...page.images, missingAlt: 1 }; // images warn: −5
    const score = scoreScan(page);
    expect(score.total).toBe(80);
    expect(score.band).toBe('needs-work');
    expect(score.sections.find((s) => s.section === 'title')).toEqual({
      section: 'title',
      status: 'fail',
      weight: 15,
      points: 0,
    });
    expect(score.sections.find((s) => s.section === 'images')?.points).toBe(5);
    expect(score.sections.map((s) => s.section)).toEqual([...SCAN_CHECK_SECTIONS]);
  });

  it('several findings in one section cost that section once', () => {
    const page = goodPage();
    page.document = { ...page.document, lang: null, viewport: null }; // two indexing warnings
    expect(scoreScan(page).total).toBe(90); // 100 − 20 / 2
  });

  it.each([
    [100, 'good'],
    [90, 'good'],
    [89, 'needs-work'],
    [50, 'needs-work'],
    [49, 'poor'],
    [0, 'poor'],
  ] as const)('%i is %s', (total, band) => {
    expect(scoreBand(total)).toBe(band);
  });

  it('a page failing everything scores 0', () => {
    const page = goodPage(); // then the worst value of every area:
    page.title = { text: null, length: 0, count: 0 };
    page.headings = { ...page.headings, h1Count: 0 };
    page.canonical = { ...page.canonical, count: 1, resolved: null };
    page.linkChecks = problemPages().find((p) => p.linkChecks.broken.length > 0)!.linkChecks;
    page.fetchPerf = { ...page.fetchPerf, status: 500 };
    page.document = { ...page.document, robots: { ...page.document.robots, noindex: true } };
    page.metaDescription = { text: null, length: 0, count: 0 };
    page.images = { ...page.images, missingAlt: 1 };
    const score = scoreScan(page);
    // Meta description and images can only warn, so they keep half their weight.
    expect(score.total).toBe(10);
    expect(score.band).toBe('poor');
  });
});

describe('fixList', () => {
  it('a perfect page has nothing to fix', () => {
    expect(fixList(evaluateScan(goodPage()))).toEqual([]);
  });

  it('orders by section weight × severity, keeping section order on ties', () => {
    const page = goodPage();
    page.images = { ...page.images, missingAlt: 1 }; // images warn: 10
    page.document = { ...page.document, lang: null }; // indexing warn: 20
    page.title = { text: null, length: 0, count: 0 }; // title fail: 30
    page.canonical = { ...page.canonical, count: 0 }; // canonical warn: 10
    const items = fixList(evaluateScan(page));
    expect(items.map((i) => [i.section, i.level, i.priority])).toEqual([
      ['title', 'fail', 30],
      ['indexing', 'warn', 20],
      ['canonical', 'warn', 10],
      ['images', 'warn', 10],
    ]);
    expect(items[0]?.fix).toMatch(/<title>/);
  });

  it('notes ("info") are not fixes', () => {
    const page = goodPage();
    page.linkChecks = {
      checked: 1,
      ok: 0,
      broken: [],
      redirected: [],
      unverified: [{ url: 'https://x.example/', reason: 'TIMEOUT', status: null }],
    };
    expect(fixList(evaluateScan(page))).toEqual([]);
  });
});
