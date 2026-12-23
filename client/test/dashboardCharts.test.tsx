import type { Keyword, RankingSnapshot, ScanTrendPoint } from '@seo/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';
import { slotRows } from '../src/features/dashboard/KeywordTrendPanel';
import {
  correlation,
  describeCorrelation,
  keywordIsForSite,
  measure,
  scoreByDay,
  sectionHealth,
  sitesOf,
} from '../src/features/dashboard/trendStats';
import { periodStartDay } from '../src/features/keywords/periods';
import { keyword, trendPoint } from './fixtures';
import { API, apiError, server } from './msw';
import { loggedIn, renderApp } from './render';
// Loaded on demand by the page; imported here so the slow import isn't part of a test's wait.
import '../src/features/dashboard/DashboardCharts';

const at = (day: number, hour = 12) => new Date(2026, 11, day, hour).toISOString();

/** Newest first, one check a day, ending on 20 December. */
function history(...positions: (number | null)[]): RankingSnapshot[] {
  return positions.map((position, i) => {
    const time = new Date(Date.UTC(2026, 11, 20 - i)).toISOString();
    return { slotStart: time, checkedAt: time, position, url: null };
  });
}

describe('trendStats', () => {
  const home = { url: 'https://a.com/', hostname: 'a.com' };
  const blog = { url: 'https://www.a.com/blog', hostname: 'www.a.com' };
  const other = { url: 'https://b.com/', hostname: 'b.com' };

  it('treats www as the same site and lists the latest scanned first', () => {
    expect(sitesOf([trendPoint(other), trendPoint(blog), trendPoint(home)])).toEqual([
      'b.com',
      'a.com',
    ]);
  });

  it('matches keywords to a site by domain or subdomain, never by a shared ending', () => {
    const matches = (targetDomain: string, site: string) =>
      keywordIsForSite({ targetDomain }, site);
    expect(matches('www.a.com', 'a.com')).toBe(true);
    expect(matches('a.com', 'blog.a.com')).toBe(true);
    expect(matches('blog.a.com', 'a.com')).toBe(true);
    expect(matches('nota.com', 'a.com')).toBe(false);
  });

  it('counts each page once, by its latest scan, and compares it with its first', () => {
    const points = [
      trendPoint({ ...home, score: 90 }),
      trendPoint({ ...blog, score: 70 }),
      trendPoint({ ...home, score: 10 }),
      trendPoint({ ...home, score: 60 }),
    ];
    // Latest: 90 and 70. Only the home page was scanned twice: 60 → 90.
    expect(measure(points, (p) => p.score)).toEqual({ value: 80, pages: 2, change: 30 });
    expect(measure([points[1]!], (p) => p.score)?.change).toBeNull();
    expect(measure([], (p) => p.score)).toBeNull();
  });

  it('counts section results over the latest scan of each page only', () => {
    const sections = trendPoint().sections;
    const health = sectionHealth([
      trendPoint({ ...home, sections: { ...sections, title: 'warn' } }),
      trendPoint({ ...blog }),
      trendPoint({ ...home, sections: { ...sections, title: 'fail' } }),
    ]);
    expect(health.find((h) => h.section === 'title')).toMatchObject({ pass: 1, warn: 1, fail: 0 });
  });

  it('averages a day’s scans per site, oldest day first, leaving other sites out', () => {
    const days = scoreByDay(
      [
        trendPoint({ ...home, completedAt: at(5), score: 90 }),
        trendPoint({ ...blog, completedAt: at(5, 1), score: 81 }),
        trendPoint({ ...other, completedAt: at(4), score: 50 }),
        trendPoint({ ...home, completedAt: at(3), score: 40 }),
      ],
      ['a.com'],
    );
    expect(days).toEqual([
      { time: new Date(2026, 11, 3).getTime(), scores: { 'a.com': 40 } },
      { time: new Date(2026, 11, 5).getTime(), scores: { 'a.com': 86 } }, // 85.5 rounded
    ]);
  });

  it('gives a correlation only for enough, varying data', () => {
    const line = (slope: number, n: number) =>
      Array.from({ length: n }, (_, x): [number, number] => [x, slope * x]);
    expect(correlation(line(2, 5))).toBeCloseTo(1);
    expect(correlation(line(-3, 6))).toBeCloseTo(-1);
    expect(correlation(line(2, 4))).toBeNull();
    expect(correlation(line(0, 8))).toBeNull(); // y never varies
    expect(
      correlation([
        [1, 2],
        [2, 1],
        [3, 4],
        [4, 3],
        [5, 5],
      ]),
    ).toBeCloseTo(0.8);
    expect(describeCorrelation(-0.72)).toBe('r = −0.72, strong negative');
    expect(describeCorrelation(0.4)).toBe('r = 0.40, medium positive');
    expect(describeCorrelation(-0.1)).toBe('r = −0.10, weak');
    expect(describeCorrelation(null)).toMatch(/at least 5/);
  });

  it('puts checks of the same slot in one row, keeping "not ranked" apart from "no check"', () => {
    const [a, b] = [keyword(), keyword()];
    const rows = slotRows([
      { keyword: a, series: 0, status: 'ready', snapshots: history(2, null) },
      { keyword: b, series: 1, status: 'ready', snapshots: history(7) },
    ]);
    expect(rows.map((r) => r.positions)).toEqual([{ [a.id]: null }, { [a.id]: 2, [b.id]: 7 }]);
  });
});

describe('dashboard', () => {
  const shoes = keyword({ term: 'shoes', targetDomain: 'a.com', lastPosition: 2 });
  const hats = keyword({ term: 'hats', targetDomain: 'b.com', lastPosition: 9 });
  const boots = keyword({ term: 'boots', targetDomain: 'a.com', lastPosition: null });
  const histories = new Map([
    [shoes.id, history(2, 5, 8)],
    [hats.id, history(9, 4)],
    [boots.id, history(null, 6)],
  ]);
  const sections = trendPoint().sections;
  const POINTS: ScanTrendPoint[] = [
    trendPoint({
      url: 'https://a.com/',
      hostname: 'a.com',
      completedAt: at(20),
      score: 85,
      ttfbMs: 300,
      sections: { ...sections, title: 'fail', images: 'warn' },
    }),
    trendPoint({
      url: 'https://b.com/',
      hostname: 'b.com',
      completedAt: at(19),
      score: 95,
      ttfbMs: 500,
    }),
    trendPoint({
      url: 'https://a.com/',
      hostname: 'a.com',
      completedAt: at(10),
      score: 60,
      ttfbMs: 900,
    }),
  ];
  let froms: (string | null)[];

  function show({
    points = POINTS,
    keywords = [shoes, hats, boots],
    route = '/',
  }: { points?: ScanTrendPoint[]; keywords?: Keyword[]; route?: string } = {}) {
    froms = [];
    loggedIn();
    server.use(
      http.get(`${API}/scans`, () => HttpResponse.json({ items: [], nextCursor: null })),
      http.get(`${API}/scans/trends`, ({ request }) => {
        froms.push(new URL(request.url).searchParams.get('from'));
        return HttpResponse.json({ items: points, truncated: false });
      }),
      http.get(`${API}/keywords`, () => HttpResponse.json({ items: keywords })),
      http.get(`${API}/keywords/:id/rankings`, ({ params }) =>
        HttpResponse.json({ items: histories.get(String(params.id)) ?? [] }),
      ),
    );
    return renderApp(route);
  }
  const panel = (name: string) => screen.findByRole('region', { name });
  const chart = async (name: string) =>
    within(await panel(name))
      .getByRole('img')
      .getAttribute('aria-label');
  const tile = async (label: string) =>
    within(await panel('Summary'))
      .getByText(label)
      .closest('div')!;

  it('shows every chart, each with its figures in words', async () => {
    show();
    expect(await chart('SEO score by site')).toBe(
      'SEO score out of 100 by site: a.com from 60 to 85; b.com 95.',
    );
    expect(await chart('Keyword positions')).toBe(
      'Google positions: shoes from position 8 to position 2; hats from position 4 to position 9; ' +
        'boots from position 6 to not in the top 10.',
    );
    expect(await chart('Winners and losers')).toBe(
      'Places gained or lost: shoes up 6; hats down 5.',
    );
    expect(await chart('Health by section')).toContain('Title 1 pass, 0 warning, 1 fail');
    expect(await chart('Page loading time')).toContain('Loading time of 3 scans');
    const relations = within(await panel('How measurements relate'));
    expect(relations.getAllByRole('img')).toHaveLength(3);
    expect(relations.getAllByText(/Needs at least 5/)).toHaveLength(3);
  });

  it('lists winners before losers, naming a drop out of the top 10', async () => {
    show();
    const items = within(await panel('Winners and losers')).getAllByRole('listitem');
    expect(items.map((li) => li.textContent)).toEqual([
      expect.stringContaining('shoes Up 6'),
      expect.stringContaining('hats Down 5'),
      expect.stringContaining('boots Dropped out'),
    ]);
  });

  it('summarizes the latest scan of each page', async () => {
    show();
    await waitFor(async () => expect(await tile('Average score')).toHaveTextContent('90 of 100'));
    expect(await tile('Average score')).toHaveTextContent('Up 25 over this period');
    expect(await tile('Open problems')).toHaveTextContent('21 failed, 1 warning on 2 pages');
    expect(await tile('Server response')).toHaveTextContent('400 msDown 600 ms over this period');
    await waitFor(async () =>
      expect(await tile('Keywords in the top 10')).toHaveTextContent('2 of 3Average position 5.5'),
    );
  });

  it('filters every chart by site, through the address bar', async () => {
    const { user } = show();
    await panel('SEO score by site');
    const lineColor = async () =>
      within(await panel('SEO score by site'))
        .getByText('b.com')
        .closest('li')!
        .querySelector('line')!
        .getAttribute('stroke');
    const colorBefore = await lineColor();
    await user.selectOptions(screen.getByLabelText('Site'), 'b.com');
    expect(await lineColor()).toBe(colorBefore);
    expect(await chart('SEO score by site')).toBe('SEO score out of 100 by site: b.com 95.');
    expect(await chart('Keyword positions')).toContain('hats');
    expect(await chart('Keyword positions')).not.toContain('shoes');
    expect(await tile('Average score')).toHaveTextContent('95 of 100');
  });

  it('opens with the filters in the address, and asks for the chosen period', async () => {
    const { user } = show({ route: '/?site=a.com&period=7' });
    expect(await chart('SEO score by site')).toContain('a.com from 60 to 85.');
    expect(screen.getByLabelText('Site')).toHaveValue('a.com');
    const from = (days: 7 | 90) => new Date(`${periodStartDay(days)}T00:00:00`).toISOString();
    expect(froms).toEqual([from(7)]);
    await user.click(screen.getByRole('button', { name: '90 days' }));
    await waitFor(() => expect(froms.at(-1)).toBe(from(90)));
    expect(screen.getByLabelText('Site')).toHaveValue('a.com'); // the other filter stays
  });

  it('a new account gets no empty charts, only what to do next', async () => {
    show({ points: [], keywords: [] });
    expect(await screen.findByText('No scans yet')).toBeInTheDocument();
    expect(await screen.findByText('No keywords tracked yet')).toBeInTheDocument();
    expect(screen.getAllByText('No scans in this period')).toHaveLength(3);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('keeps the keyword charts when the scan data fails, with a retry', async () => {
    show();
    server.use(http.get(`${API}/scans/trends`, () => apiError(500, 'INTERNAL', 'Oops')));
    expect(await panel('Keyword positions')).toBeInTheDocument();
    expect(await tile('Average score')).toHaveTextContent('Couldn’t load');
    expect(screen.getByRole('button', { name: /try again|retry/i })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'SEO score by site' })).not.toBeInTheDocument();
  });
});
