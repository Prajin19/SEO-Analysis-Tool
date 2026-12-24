import type { DiffProblem, ScanDiff } from '@seo/shared';
import { describe, expect, it } from 'vitest';
import type { PageCheck } from '../src/checkPages.js';
import { hasNewProblems, renderSummary, summaryTitle } from '../src/summary.js';

const problem = (over: Partial<DiffProblem> = {}): DiffProblem => ({
  id: 'h1-missing',
  section: 'headings',
  level: 'fail',
  priority: 20,
  message: 'The page has no H1 heading.',
  fix: 'Add one <h1> that states the main topic of the page.',
  ...over,
});
const alt = (count: number) =>
  problem({ id: 'alt-missing', message: `${count} of 5 images have no alt attribute.` });

type Compared = Extract<ScanDiff, { kind: 'compared' }>;
const compared = (over: Partial<Compared> = {}): PageCheck => ({
  page: '/shoes',
  kind: 'compared',
  scores: { before: 85, after: 85 },
  added: [],
  worse: [],
  improved: [],
  fixed: [],
  unchanged: [],
  ignoredNoindex: false,
  unsureLinks: [],
  ...over,
});
const newPage = (problems: DiffProblem[]): PageCheck => ({
  page: '/new',
  kind: 'new-page',
  score: 90,
  problems,
  ignoredNoindex: false,
  unsureLinks: [],
});

describe('summaryTitle', () => {
  it.each<[PageCheck[], string]>([
    [[compared()], 'SEO check: no new problems'],
    [
      [compared({ added: [problem()], worse: [{ before: alt(1), after: alt(2) }] })],
      'SEO check: 2 new problems',
    ],
    [[compared({ added: [problem()], fixed: [alt(1)] })], 'SEO check: 1 new problem, 1 fixed'],
    [[compared({ fixed: [alt(1)] })], 'SEO check: no new problems, 1 fixed'],
    [[newPage([problem()])], 'SEO check: 1 new problem'],
    [[{ page: '/', kind: 'page-fails', status: 500 }], 'SEO check: 1 page fails'],
    [
      [compared(), { page: '/x', kind: 'live-fails', status: 503 }],
      'SEO check: no new problems, 1 page not checked',
    ],
    [
      [{ page: '/', kind: 'unreadable', side: 'preview', code: 'TIMEOUT' }],
      'SEO check: no page could be checked',
    ],
  ])('sums up %#', (checks, title) => {
    expect(summaryTitle(checks)).toBe(title);
  });
});

describe('renderSummary', () => {
  it('shows both scores and only what changed, with how to fix it', () => {
    const text = renderSummary([
      compared({
        scores: { before: 85, after: 78 },
        added: [problem()],
        worse: [{ before: alt(1), after: alt(2) }],
        improved: [{ before: alt(4), after: alt(3) }],
        fixed: [problem({ message: 'No viewport meta tag.' })],
        unchanged: [problem({ message: 'An old problem.' })],
      }),
    ]);
    expect(text).toContain('| `/shoes` | 85 | **78** |');
    expect(text).toContain('**New:** The page has no H1 heading.');
    expect(text).toContain('*Fix:* Add one &lt;h1&gt; that states');
    expect(text).toContain('**Worse:** 2 of 5 images have no alt attribute. Before: 1 of 5 images');
    expect(text).toContain('**Better:** 3 of 5 images');
    expect(text).toContain('**Fixed:** No viewport meta tag.');
    expect(text).not.toContain('An old problem');
    expect(text).toContain('1 problem was there before');
    expect(text).toContain('Not compared: speed');
  });

  it('lists a few broken links and counts the rest', () => {
    const urls = Array.from({ length: 7 }, (_, i) => `https://other.com/${i}`);
    const text = renderSummary([
      compared({ added: [problem({ id: 'broken-links', message: '7 links are broken.', urls })] }),
    ]);
    expect(text).toContain('`https://other.com/4`');
    expect(text).not.toContain('`https://other.com/5`');
    expect(text).toContain('and 2 more');
    // The app's advice points to its own list of links.
    expect(text).toContain('*Fix:* Update or remove these links.');
  });

  it('mentions what it didn’t count', () => {
    const text = renderSummary([
      compared({ ignoredNoindex: true, unsureLinks: ['https://www.shop.com/soon'] }),
    ]);
    expect(text).toMatch(/noindex/);
    expect(text).toContain('`https://www.shop.com/soon`');
  });

  it.each<[PageCheck, RegExp]>([
    [{ page: '/a', kind: 'page-fails', status: 500 }, /answers with error 500/],
    [{ page: '/a', kind: 'page-fails', status: 401 }, /login.*vercel-bypass-secret/],
    [{ page: '/a', kind: 'live-fails', status: 503 }, /live page.*error 503/],
    [
      { page: '/a', kind: 'other-page', address: 'https://vercel.com/login' },
      /leads to `https:\/\/vercel\.com\/login`.*login/,
    ],
    [{ page: '/a', kind: 'unreadable', side: 'preview', code: 'TIMEOUT' }, /preview.*too long/],
    [{ page: '/a', kind: 'unreadable', side: 'live', code: 'SOMETHING' }, /live page.*SOMETHING/],
    [{ page: '/a', kind: 'unreadable', side: 'preview', code: 'BLOCKED_ADDRESS' }, /allow-local/],
    [newPage([]), /new page/i],
  ])('explains %j', (check, message) => {
    expect(renderSummary([check])).toMatch(message);
  });

  it('can’t be broken by an address made to look like Markdown', () => {
    const urls = [
      'https://evil.com/?`@everyone|<img src=x>`\n# Hi',
      `https://e.com/${'a'.repeat(999)}`,
    ];
    const text = renderSummary([
      { ...compared({ added: [problem({ id: 'broken-links', urls })] }), page: '/a|b`' },
    ]);
    expect(text).toContain('| `/a%7Cb%60` | 85 | **85** |');
    expect(text).toContain('`https://evil.com/?%60@everyone%7C<img src=x>%60 # Hi`');
    expect(text.split('\n').every((line) => line.length < 400)).toBe(true);
  });
});

describe('hasNewProblems', () => {
  it.each<[boolean, PageCheck]>([
    [false, compared({ fixed: [problem()], unchanged: [problem()] })],
    [true, compared({ added: [problem()] })],
    [true, compared({ worse: [{ before: alt(1), after: alt(2) }] })],
    [true, newPage([problem()])],
    [false, newPage([])],
    [true, { page: '/', kind: 'page-fails', status: 500 }],
    // Nobody can vouch for a preview that wasn't read; a broken live site isn't the change's fault.
    [true, { page: '/', kind: 'other-page', address: 'https://a.com/login' }],
    [true, { page: '/', kind: 'unreadable', side: 'preview', code: 'TIMEOUT' }],
    [false, { page: '/', kind: 'unreadable', side: 'live', code: 'TIMEOUT' }],
    [false, { page: '/', kind: 'live-fails', status: 503 }],
  ])('is %s for %j', (expected, check) => {
    expect(hasNewProblems([compared(), check])).toBe(expected);
  });
});
