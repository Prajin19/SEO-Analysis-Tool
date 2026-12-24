import {
  checkNewPage,
  diffScans,
  evaluateScan,
  METRIC_LIMITS,
  scoreScan,
  type ScanDiff,
  type ScanResult,
} from '@seo/shared';
import { describe, expect, it } from 'vitest';
import { perfectResult } from './helpers/scanResult.js';

const LIVE = 'https://www.shop.com';
const PREVIEW = 'https://shop-git-fix.vercel.app';

/** The same faultless page at another address; its canonical link always names the live one. */
function page(origin: string, edit: (result: ScanResult) => void = () => {}): ScanResult {
  const result = perfectResult();
  result.url = `${origin}/shoes`;
  result.canonical = {
    ...result.canonical,
    href: `${LIVE}/shoes`,
    resolved: `${LIVE}/shoes`,
    sameHost: origin === LIVE,
  };
  edit(result);
  return result;
}
const live = (edit?: (result: ScanResult) => void) => page(LIVE, edit);
const preview = (edit?: (result: ScanResult) => void) => page(PREVIEW, edit);

function compared(before: ScanResult, after: ScanResult): Extract<ScanDiff, { kind: 'compared' }> {
  const diff = diffScans(before, after);
  if (diff.kind !== 'compared') throw new Error(`Expected a comparison, got ${diff.kind}`);
  return diff;
}
const ids = (problems: { id: string }[]) => problems.map(({ id }) => id);

/** Breaks these links, and lists them as found on the page. */
const breakLinks =
  (...urls: string[]) =>
  (result: ScanResult) => {
    result.links.candidates = urls;
    result.linkChecks.broken = urls.map((url) => ({ url, status: 404 as const }));
    result.linkChecks.checked = result.linkChecks.ok + urls.length;
  };

const noH1 = (result: ScanResult) => {
  result.headings = { ...result.headings, h1Count: 0, h1Texts: [], levels: [2] };
};
const missingAlt = (count: number) => (result: ScanResult) => {
  result.images = { ...result.images, total: 5, missingAlt: count, withAlt: 5 - count };
};

const status = (code: number) => (r: ScanResult) => {
  r.fetchPerf.status = code;
  noH1(r);
};

describe('diffScans', () => {
  it('finds nothing when only the address differs', () => {
    const diff = compared(live(), preview());
    expect(diff).toMatchObject({ added: [], worse: [], improved: [], fixed: [], unchanged: [] });
    expect(diff.scores).toEqual({ before: 100, after: 100 });
  });

  it('separates new, fixed and unchanged problems', () => {
    const before = live((r) => {
      r.document.lang = null;
      r.document.viewport = null;
    });
    const after = preview((r) => {
      r.document.lang = null;
      noH1(r);
    });
    const diff = compared(before, after);
    expect(ids(diff.added)).toEqual(['h1-missing']);
    expect(ids(diff.fixed)).toEqual(['viewport-missing']);
    expect(ids(diff.unchanged)).toEqual(['language-missing']);
    expect(diff.added[0]).toMatchObject({ section: 'headings', level: 'fail' });
    expect(diff.added[0]!.fix).toMatch(/Add one <h1>/);
  });

  it('recognises a problem by what it is, not by the numbers in its text', () => {
    const before = live(missingAlt(2));
    expect(ids(compared(before, preview(missingAlt(2))).unchanged)).toEqual(['alt-missing']);

    const worse = compared(before, preview(missingAlt(4)));
    expect(worse.worse).toHaveLength(1);
    expect(worse.worse[0]!.before.message).toMatch(/^2 of 5/);
    expect(worse.worse[0]!.after.message).toMatch(/^4 of 5/);
    expect(worse.added).toEqual([]);

    expect(compared(before, preview(missingAlt(1))).improved).toHaveLength(1);
  });

  it('sees a title that went from too short to too long as fixed and new', () => {
    const title = (length: number) => (r: ScanResult) => {
      r.title = { text: 'x'.repeat(length), length, count: 1 };
    };
    const diff = compared(live(title(5)), preview(title(90)));
    expect(ids(diff.fixed)).toEqual(['title-too-short']);
    expect(ids(diff.added)).toEqual(['title-too-long']);
  });

  it('lists the most important problem first', () => {
    const after = preview((r) => {
      missingAlt(1)(r);
      r.title = { text: null, length: 0, count: 0 };
      noH1(r);
    });
    expect(ids(compared(live(), after).added)).toEqual([
      'title-missing',
      'h1-missing',
      'alt-missing',
    ]);
  });

  describe('false alarms', () => {
    const header = (r: ScanResult) => {
      r.document.robots = {
        noindex: true,
        nofollow: false,
        directives: ['index', 'noindex'],
        sources: ['meta', 'x-robots-tag'],
        noindexSources: ['x-robots-tag'],
      };
    };
    const metaTag = (r: ScanResult) => {
      r.document.robots = {
        noindex: true,
        nofollow: false,
        directives: ['noindex'],
        sources: ['meta'],
        noindexSources: ['meta'],
      };
    };
    const both = (r: ScanResult) => {
      header(r);
      r.document.robots.noindexSources = ['meta', 'x-robots-tag'];
    };

    it('ignores a noindex header, which hosts add to previews, and says so', () => {
      const diff = compared(live(), preview(header));
      expect(diff.added).toEqual([]);
      expect(diff.scores.after).toBe(100);
      expect(diff.ignoredNoindex).toBe(true);
    });

    it.each([
      ['the page’s own tag', metaTag],
      ['both', both],
    ])('reports noindex from %s', (_case, edit) => {
      const diff = compared(live(), preview(edit));
      expect(ids(diff.added)).toEqual(['noindex']);
      expect(diff.ignoredNoindex).toBe(false);
    });

    it('keeps a noindex header the live page has too', () => {
      expect(ids(compared(live(header), preview(header)).unchanged)).toEqual(['noindex']);
    });

    it('doesn’t call noindex fixed when the live page’s own header still says it', () => {
      const diff = compared(live(both), preview(header));
      expect(diff.fixed).toEqual([]);
      expect(ids(diff.unchanged)).toEqual(['noindex']);
      expect(diff.ignoredNoindex).toBe(false);
    });

    it('sees a removed noindex tag as fixed, even behind a preview’s header', () => {
      expect(ids(compared(live(metaTag), preview(header)).fixed)).toEqual(['noindex']);
    });

    it('accepts a canonical link to the live site, with or without www', () => {
      const bare = preview((r) => {
        r.canonical.resolved = 'https://shop.com/shoes';
      });
      expect(compared(live(), bare).added).toEqual([]);
    });

    it('reports a canonical link to a third site', () => {
      const elsewhere = preview((r) => {
        r.canonical.resolved = 'https://staging.other.com/shoes';
      });
      expect(ids(compared(live(), elsewhere).added)).toEqual(['canonical-other-host']);
    });

    it('doesn’t compare speed or the redirects on the way to the page', () => {
      const slow = (r: ScanResult) => {
        r.fetchPerf = { ...r.fetchPerf, ttfbMs: 5000, redirects: 4 };
      };
      const later = compared(live(), preview(slow));
      expect(later.added).toEqual([]);
      expect(later.scores).toEqual({ before: 100, after: 100 });
      const earlier = compared(live(slow), preview());
      expect(earlier.fixed).toEqual([]);
      expect(earlier.scores.after).toBe(earlier.scores.before);
    });
  });

  describe('broken links', () => {
    it('names the new and the fixed ones, matching pages of the site by path', () => {
      const before = live(breakLinks(`${LIVE}/old`, `${LIVE}/gone`));
      const after = preview(breakLinks(`${PREVIEW}/gone`, 'https://other.com/x'));
      const diff = compared(before, after);
      expect(diff.added).toMatchObject([
        {
          id: 'broken-links',
          message: '1 link is broken (404 or 410).',
          urls: ['https://other.com/x'],
        },
      ]);
      expect(diff.fixed).toMatchObject([{ id: 'broken-links', urls: [`${LIVE}/old`] }]);
      expect(diff.unchanged).toMatchObject([{ id: 'broken-links', urls: [`${PREVIEW}/gone`] }]);
    });

    it('can’t judge a new link to the live site: the page may arrive with this change', () => {
      const diff = compared(live(), preview(breakLinks(`${LIVE}/new-page`)));
      expect(diff.added).toEqual([]);
      expect(diff.unsureLinks).toEqual([`${LIVE}/new-page`]);
      expect(diff.scores.after).toBe(100);
    });

    it('can’t judge a link that couldn’t be checked on the other side', () => {
      const url = 'https://other.com/x';
      const unverified = (r: ScanResult) => {
        r.links.candidates = [url];
        r.linkChecks.unverified = [{ url, reason: 'TIMEOUT', status: null }];
        r.linkChecks.checked = 4;
      };
      const appeared = compared(live(unverified), preview(breakLinks(url)));
      expect(appeared.added).toEqual([]);
      expect(appeared.unsureLinks).toEqual([url]);

      const vanished = compared(live(breakLinks(url)), preview(unverified));
      expect(vanished.fixed).toEqual([]);
      expect(vanished.unsureLinks).toEqual([url]);
      expect(vanished.scores.after).toBe(vanished.scores.before);
    });

    it('can’t judge a link outside the part of a long list that was checked', () => {
      const many = (r: ScanResult) => {
        r.links.candidates = Array.from(
          { length: METRIC_LIMITS.maxLinkCandidates },
          (_, i) => `https://other.com/${i}`,
        );
      };
      const url = 'https://other.com/x';
      expect(compared(live(many), preview(breakLinks(url))).unsureLinks).toEqual([url]);
      expect(compared(live(breakLinks(url)), preview(many)).unsureLinks).toEqual([url]);
    });
  });

  describe('pages that can’t be compared', () => {
    it('says that the changed page fails, instead of listing an error page’s problems', () => {
      expect(diffScans(live(), preview(status(500)))).toEqual({ kind: 'page-fails', status: 500 });
      expect(diffScans(live(status(500)), preview(status(404)))).toEqual({
        kind: 'page-fails',
        status: 404,
      });
    });

    it.each([404, 410])('lists every problem of a page that isn’t live yet (%i)', (code) => {
      const diff = diffScans(live(status(code)), preview(missingAlt(1)));
      expect(diff).toMatchObject({
        kind: 'new-page',
        score: 95,
        problems: [{ id: 'alt-missing' }],
      });
    });

    it('doesn’t call a page new because the live site is down', () => {
      expect(diffScans(live(status(503)), preview())).toEqual({ kind: 'live-fails', status: 503 });
    });
  });

  it('checks a new page without a scan of the live one', () => {
    const after = preview((r) => {
      missingAlt(1)(r);
      breakLinks(`${LIVE}/new-page`)(r);
    });
    const diff = checkNewPage(LIVE, after);
    expect(diff).toEqual(diffScans(live(status(404)), after));
    expect(diff).toMatchObject({ kind: 'new-page', unsureLinks: [`${LIVE}/new-page`] });
  });

  it('gives the live page the same score as the app does', () => {
    const before = live((r) => {
      missingAlt(3)(r);
      r.fetchPerf.ttfbMs = 1000;
    });
    expect(compared(before, preview()).scores.before).toBe(scoreScan(before).total);
  });

  it('leaves the scans as they were', () => {
    const [before, after] = [live(noH1), preview(breakLinks(`${LIVE}/new-page`))];
    const copies = structuredClone([before, after]);
    diffScans(before, after);
    expect([before, after]).toEqual(copies);
    expect(evaluateScan(after).links.status).toBe('fail');
  });
});
