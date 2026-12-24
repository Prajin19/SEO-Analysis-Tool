import {
  findChangeEvents,
  findPageChanges,
  METRIC_LIMITS,
  type PageChangeField,
  type ScanResult,
} from '@seo/shared';
import { describe, expect, it } from 'vitest';
import { perfectResult } from './helpers/scanResult.js';

/** A perfect page with some measurements replaced. */
function page(edit: (result: ScanResult) => void = () => {}): ScanResult {
  const result = perfectResult();
  edit(result);
  return result;
}

const BROKEN = ['https://example.com/a', 'https://example.com/b'];
/** A page with these links, of which some are broken and some couldn't be verified. */
function withLinks(candidates: string[], broken: string[], unverified: string[] = []): ScanResult {
  return page((r) => {
    r.links.candidates = candidates;
    r.linkChecks = {
      checked: candidates.length,
      ok: candidates.length - broken.length - unverified.length,
      broken: broken.map((url) => ({ url, status: 404 })),
      redirected: [],
      unverified: unverified.map((url) => ({ url, reason: 'TIMEOUT', status: null })),
    };
  });
}

describe('findPageChanges', () => {
  it('finds nothing between two scans of the same page, whatever its speed', () => {
    const slower = page((r) => {
      r.fetchPerf = { status: 200, ttfbMs: 2_000, totalMs: 4_000, htmlBytes: 99, redirects: 0 };
    });
    expect(findPageChanges(page(), slower)).toEqual([]);
  });

  it.each<[PageChangeField, (r: ScanResult) => void, string | null, string | null]>([
    ['title', (r) => (r.title.text = 'New'), 'A good title that is about forty characters', 'New'],
    [
      'metaDescription',
      (r) => (r.metaDescription = { text: null, length: 0, count: 0 }),
      'A'.repeat(120),
      null,
    ],
    ['mainHeading', (r) => (r.headings.h1Texts = ['Hello']), 'Welcome', 'Hello'],
    ['headingOutline', (r) => (r.headings.levels = [1, 2, 3]), 'H1 H2', 'H1 H2 H3'],
    [
      'canonical',
      (r) => (r.canonical.resolved = 'https://example.com/x'),
      'https://example.com/',
      'https://example.com/x',
    ],
    ['robots', (r) => (r.document.robots.noindex = true), 'index, follow', 'noindex, follow'],
    ['language', (r) => (r.document.lang = 'fr'), 'en', 'fr'],
    ['viewport', (r) => (r.document.viewport = null), 'width=device-width, initial-scale=1', null],
    ['missingAlt', (r) => (r.images.missingAlt = 2), '0', '2'],
  ])('reports a changed %s', (field, edit, from, to) => {
    expect(findPageChanges(page(), page(edit))).toEqual([{ field, from, to }]);
  });

  it('counts removing a duplicate as a change', () => {
    const doubled = page((r) => (r.title = { text: 'Shoes', length: 5, count: 2 }));
    const single = page((r) => (r.title = { text: 'Shoes', length: 5, count: 1 }));
    expect(findPageChanges(doubled, single)).toEqual([
      { field: 'title', from: 'Shoes (2 copies)', to: 'Shoes' },
    ]);
  });

  it('reports only the address when the scan ended on another page', () => {
    const moved = page((r) => {
      r.url = 'https://example.com/new';
      r.title.text = 'Other';
    });
    expect(findPageChanges(page(), moved)).toEqual([
      { field: 'address', from: 'https://example.com/', to: 'https://example.com/new' },
    ]);
  });

  describe('broken links', () => {
    const fixed = (before: ScanResult, after: ScanResult) =>
      findPageChanges(before, after).map(({ from, to }) => [from, to]);

    it('counts links that work now or were removed', () => {
      expect(fixed(withLinks(BROKEN, BROKEN), withLinks([BROKEN[0]!], []))).toEqual([['2', '0']]);
      expect(fixed(withLinks(BROKEN, BROKEN), withLinks(BROKEN, [BROKEN[1]!]))).toEqual([
        ['2', '1'],
      ]);
    });

    it('does not count a link that couldn’t be verified this time', () => {
      expect(
        fixed(withLinks(BROKEN, BROKEN), withLinks(BROKEN, [BROKEN[0]!], [BROKEN[1]!])),
      ).toEqual([]);
    });

    it('does not count a link that may have fallen outside the checked ones', () => {
      const others = Array.from(
        { length: METRIC_LIMITS.maxLinkCandidates },
        (_, i) => `https://example.com/new-${i}`,
      );
      expect(fixed(withLinks(BROKEN, BROKEN), withLinks(others, []))).toEqual([]);
    });

    it('does not call a newly broken link an edit', () => {
      expect(fixed(withLinks(BROKEN, []), withLinks(BROKEN, BROKEN))).toEqual([]);
    });
  });
});

describe('findChangeEvents', () => {
  const titled = (text: string, day: number, status = 200) => ({
    completedAt: `2026-01-0${day}T01:00:00.000Z`,
    result: page((r) => {
      r.title.text = text;
      r.fetchPerf.status = status;
    }),
  });

  it('dates each change between the last scan without it and the first with it', () => {
    const scans = [titled('A', 1), titled('A', 2), titled('B', 3), titled('B', 4), titled('C', 5)];
    const events = findChangeEvents([...scans].reverse()); // the order given doesn't matter
    expect(events.map(({ since, seenAt }) => [since.slice(8, 10), seenAt.slice(8, 10)])).toEqual([
      ['02', '03'],
      ['04', '05'],
    ]);
    expect(events[0]!.changes).toEqual([{ field: 'title', from: 'A', to: 'B' }]);
  });

  it('skips error pages, so an outage is not two changes', () => {
    expect(findChangeEvents([titled('A', 1), titled('Not found', 2, 404), titled('A', 3)])).toEqual(
      [],
    );
  });

  it('finds nothing in fewer than two scans', () => {
    expect(findChangeEvents([])).toEqual([]);
    expect(findChangeEvents([titled('A', 1)])).toEqual([]);
  });
});
