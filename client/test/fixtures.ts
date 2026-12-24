import type {
  JudgedChange,
  Keyword,
  Scan,
  ScanResult,
  ScanSummary,
  ScanTrendPoint,
  Comparison,
  PageFacts,
} from '@seo/shared';

export const USER = {
  id: '665f1c2e9b1d4a0012345678',
  email: 'ann@example.com',
  createdAt: '2026-11-29T06:00:00.000Z',
};

export const RESULT: ScanResult = {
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
  images: {
    total: 2,
    missingAlt: 1,
    emptyAlt: 0,
    withAlt: 1,
    missingAltExamples: ['https://example.com/a.png'],
  },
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
  linkChecks: {
    checked: 3,
    ok: 1,
    broken: [{ url: 'https://example.com/gone', status: 404 }],
    redirected: [],
    unverified: [{ url: 'https://slow.example/', reason: 'TIMEOUT', status: null }],
  },
};

let n = 0;
const id = () => (0x665f1c2e9b1d4a0000000000n + BigInt(++n)).toString(16).padStart(24, '0');

export function scanSummary(overrides: Partial<ScanSummary> = {}): ScanSummary {
  return {
    id: id(),
    url: 'https://example.com/',
    hostname: 'example.com',
    scanStatus: 'completed',
    scanError: null,
    reportStatus: null,
    createdAt: '2026-11-29T06:00:00.000Z',
    startedAt: '2026-11-29T06:00:00.000Z',
    completedAt: '2026-11-29T06:00:02.000Z',
    ...overrides,
  };
}

export function completedScan(overrides: Partial<Scan> = {}): Scan {
  return { ...scanSummary(), result: RESULT, report: null, ...overrides };
}

export function keyword(overrides: Partial<Keyword> = {}): Keyword {
  return {
    id: id(),
    term: 'best running shoes',
    targetDomain: 'example.com',
    country: 'us',
    active: true,
    createdAt: '2026-11-29T05:00:00.000Z',
    nextCheckAt: '2026-11-29T12:00:00.000Z',
    lastCheckedAt: '2026-11-29T06:05:00.000Z',
    lastPosition: 3,
    pageUrl: null,
    ...overrides,
  };
}

/** One scan on the dashboard's charts: everything passes unless overridden. */
export function trendPoint(overrides: Partial<ScanTrendPoint> = {}): ScanTrendPoint {
  return {
    id: id(),
    url: 'https://example.com/',
    hostname: 'example.com',
    completedAt: '2026-11-29T06:00:02.000Z',
    score: 100,
    sections: {
      title: 'pass',
      metaDescription: 'pass',
      headings: 'pass',
      canonical: 'pass',
      images: 'pass',
      links: 'pass',
      performance: 'pass',
      indexing: 'pass',
    },
    ttfbMs: 250,
    totalMs: 400,
    htmlBytes: 20_480,
    ...overrides,
  };
}

/** One change to a watched page, improved unless overridden. */
export function judgedChange(overrides: Partial<JudgedChange> = {}): JudgedChange {
  return {
    since: '2026-10-19T01:00:00.000Z',
    seenAt: '2026-10-20T01:00:00.000Z',
    changes: [{ field: 'title', from: 'Shoes', to: 'Running shoes for beginners' }],
    verdict: {
      kind: 'improved',
      before: 8,
      after: 5,
      final: true,
      compared: {
        before: { from: '2026-10-05T01:00:00.000Z', to: '2026-10-19T01:00:00.000Z' },
        after: { from: '2026-10-23T01:00:00.000Z', to: '2026-11-06T01:00:00.000Z' },
      },
    },
    otherKeywords: [],
    ...overrides,
  };
}

export function pageFacts(overrides: Partial<PageFacts> = {}): PageFacts {
  return {
    keywordInTitle: true,
    keywordInHeading: true,
    keywordInDescription: true,
    keywordInText: true,
    structuredData: ['Product'],
    words: 900,
    ...overrides,
  };
}

/** Your page at 5 lacks the keyword in its heading; the page at 2 couldn't be read. */
export function comparison(overrides: Partial<Comparison> = {}): Comparison {
  return {
    comparedAt: '2026-12-24T10:00:00.000Z',
    rankedAt: '2026-12-23T10:00:00.000Z',
    yours: {
      position: 5,
      url: 'https://example.com/shoes',
      facts: pageFacts({ keywordInHeading: false, words: 640 }),
      unreadable: null,
      texts: { title: 'Best running shoes', heading: 'Welcome' },
    },
    others: [
      { position: 1, url: 'https://first.com/guide', facts: pageFacts(), unreadable: null },
      { position: 2, url: 'https://second.com/', facts: null, unreadable: 'not-allowed' },
      {
        position: 3,
        url: 'https://third.com/',
        facts: pageFacts({ words: 1850 }),
        unreadable: null,
      },
    ],
    gaps: [{ feature: 'keywordInHeading', have: 2, read: 2 }],
    ...overrides,
  };
}
