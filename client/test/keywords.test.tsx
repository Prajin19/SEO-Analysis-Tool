import type { RankingSnapshot } from '@seo/shared';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { ResponsiveContainer } from 'recharts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isAwaitingFirstCheck,
  keywordRefetchInterval,
} from '../src/features/keywords/keywordPolling';
import {
  chartSummary,
  RankingChart,
  shouldDrawDot,
  toChartPoints,
} from '../src/features/keywords/RankingChart';
import { formatDateTime, localDayRange } from '../src/lib/format';
import { keyword } from './fixtures';
import { API, apiError, server } from './msw';
import { loggedIn, renderApp } from './render';

// The keywords table loads each keyword's history; tests that care override this.
beforeEach(() => {
  server.use(http.get(`${API}/keywords/:id/rankings`, () => HttpResponse.json({ items: [] })));
});

function keywordList(items: ReturnType<typeof keyword>[]) {
  server.use(http.get(`${API}/keywords`, () => HttpResponse.json({ items })));
}

describe('keywords page', () => {
  it('lists keywords with position and local check times, and adds one', async () => {
    loggedIn();
    const existing = keyword({ term: 'running shoes' });
    let items = [existing];
    let body: unknown;
    server.use(
      http.get(`${API}/keywords`, () => HttpResponse.json({ items })),
      http.post(`${API}/keywords`, async ({ request }) => {
        body = await request.json();
        const created = keyword({ term: 'trail shoes', lastCheckedAt: null, lastPosition: null });
        items = [...items, created];
        return HttpResponse.json(created, { status: 201 });
      }),
    );
    const { user } = renderApp('/keywords');

    const table = await screen.findByRole('table');
    expect(within(table).getByRole('rowheader', { name: 'running shoes' })).toBeInTheDocument();
    expect(within(table).getByText('Position 3')).toBeInTheDocument();
    expect(screen.getByText(/fixed UTC schedule/)).toBeInTheDocument();

    await user.type(screen.getByLabelText('Keyword'), 'trail shoes');
    await user.type(screen.getByLabelText('Your domain'), 'Example.com');
    await user.selectOptions(screen.getByLabelText('Country'), 'gb');
    await user.click(screen.getByRole('button', { name: 'Add keyword' }));

    expect(await screen.findByText(/Now tracking “trail shoes”/)).toBeInTheDocument();
    expect(body).toEqual({ term: 'trail shoes', targetDomain: 'example.com', country: 'gb' });
    expect(
      await within(screen.getByRole('table')).findByText('Not checked yet'),
    ).toBeInTheDocument();
  });

  it('rejects a URL as the domain before sending', async () => {
    loggedIn();
    keywordList([]);
    const { user } = renderApp('/keywords');
    await user.type(await screen.findByLabelText('Keyword'), 'shoes');
    await user.type(screen.getByLabelText('Your domain'), 'https://example.com/page');
    await user.click(screen.getByRole('button', { name: 'Add keyword' }));
    expect(screen.getByText(/bare hostname/)).toBeInTheDocument();
  });

  it('replaces the form with an explanation at the 3-keyword limit', async () => {
    loggedIn();
    keywordList([keyword({ term: 'a' }), keyword({ term: 'b' }), keyword({ term: 'c' })]);
    renderApp('/keywords');
    expect(await screen.findByText(/tracking 3 of 3 keywords/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add keyword' })).not.toBeInTheDocument();
  });

  it.each([
    [409, 'KEYWORD_EXISTS', /already tracking this keyword/],
    [422, 'KEYWORD_LIMIT', /at most 3 keywords/],
    [403, 'CSRF_ORIGIN', /address it does not trust/],
  ])('explains %i %s from the server', async (status, code, message) => {
    loggedIn();
    keywordList([]);
    server.use(
      http.post(`${API}/keywords`, () =>
        apiError(
          status,
          code,
          'server text',
          code === 'KEYWORD_LIMIT' ? { details: { limit: 3 } } : {},
        ),
      ),
    );
    const { user } = renderApp('/keywords');
    await user.type(await screen.findByLabelText('Keyword'), 'shoes');
    await user.type(screen.getByLabelText('Your domain'), 'example.com');
    await user.click(screen.getByRole('button', { name: 'Add keyword' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
  });

  it('deletes a keyword after confirmation', async () => {
    loggedIn();
    const target = keyword({ term: 'old keyword' });
    let items = [target];
    const deleted: string[] = [];
    server.use(
      http.get(`${API}/keywords`, () => HttpResponse.json({ items })),
      http.delete(`${API}/keywords/:id`, ({ params }) => {
        deleted.push(String(params.id));
        items = [];
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { user } = renderApp('/keywords');

    await user.click(await screen.findByRole('button', { name: 'Delete old keyword' }));
    expect(confirm).toHaveBeenCalled();
    expect(await screen.findByText('No keywords tracked yet')).toBeInTheDocument();
    expect(deleted).toEqual([target.id]);
    confirm.mockRestore();
  });
});

describe('ranking history', () => {
  const snapshots: RankingSnapshot[] = [
    {
      slotStart: '2026-11-29T12:00:00.000Z',
      checkedAt: '2026-11-29T12:05:00.000Z',
      position: 2,
      url: 'https://example.com/a',
    },
    {
      slotStart: '2026-11-29T06:00:00.000Z',
      checkedAt: '2026-11-29T06:05:00.000Z',
      position: null,
      url: null,
    },
    {
      slotStart: '2026-11-29T00:00:00.000Z',
      checkedAt: '2026-11-29T00:05:00.000Z',
      position: 5,
      url: 'https://example.com/a',
    },
  ];

  it('shows the chart summary and a table where null is "Not in top 10", never 0', async () => {
    loggedIn();
    const k = keyword();
    keywordList([k]);
    server.use(
      http.get(`${API}/keywords/:id/rankings`, () => HttpResponse.json({ items: snapshots })),
    );
    renderApp(`/keywords/${k.id}`);

    expect(
      await screen.findByRole('img', {
        name: 'Ranking position over 3 checks: latest position 2, best position 2.',
      }),
    ).toBeInTheDocument();
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getAllByRole('cell')[1]?.textContent)).toEqual([
      '2',
      'Not in top 10',
      '5',
    ]);
  });

  it('sends the chosen local days as an inclusive ISO range', async () => {
    loggedIn();
    const k = keyword();
    keywordList([k]);
    const searches: URLSearchParams[] = [];
    server.use(
      http.get(`${API}/keywords/:id/rankings`, ({ request }) => {
        searches.push(new URL(request.url).searchParams);
        return HttpResponse.json({ items: [] });
      }),
    );
    const { user } = renderApp(`/keywords/${k.id}`);

    expect(await screen.findByText('No checks yet')).toBeInTheDocument();
    await user.type(screen.getByLabelText('From'), '2026-11-01');
    await user.type(screen.getByLabelText('To'), '2026-11-30');
    await user.click(screen.getByRole('button', { name: 'Apply' }));

    expect(await screen.findByText('No checks in this date range')).toBeInTheDocument();
    const last = searches.at(-1)!;
    expect(last.get('from')).toBe(new Date('2026-11-01T00:00:00').toISOString());
    expect(last.get('to')).toBe(new Date('2026-11-30T23:59:59.999').toISOString());
  });

  it('chart data: oldest first, and null positions are a gap with a separate marker', () => {
    const points = toChartPoints(snapshots);
    expect(points.map((p) => p.position)).toEqual([5, null, 2]);
    expect(points.map((p) => p.notRanked)).toEqual([null, 11, null]);
    expect(points.some((p) => p.position === 0)).toBe(false);
  });

  describe('chart dots', () => {
    /** Checks `spacing` px apart, as the chart library lays them out. */
    const laidOut = (spacing: number, ...values: (number | null)[]) =>
      values.map((value, i) => ({ x: 90 + i * spacing, value }));
    const drawn = (points: ReturnType<typeof laidOut>) =>
      points.map((_, i) => shouldDrawDot(points, i));

    it('are drawn when there is room and left out when they would overlap', () => {
      expect(drawn(laidOut(20, 3, 4, 5))).toEqual([true, true, true]);
      expect(drawn(laidOut(5, 3, 4, 5))).toEqual([false, false, false]);
    });

    it('always mark a check that has no line, so it cannot disappear', () => {
      expect(drawn(laidOut(2, 3, 4, null, 7, null, 5))).toEqual([
        false,
        false,
        false,
        true,
        false,
        true,
      ]);
      expect(drawn(laidOut(0, 3))).toEqual([true]);
    });
  });

  it('the chart tooltip shows the date and position only, for ranked and unranked checks', async () => {
    const days: [string, number | null][] = [
      ['2026-11-01T06:00:00.000Z', 3],
      ['2026-11-02T06:00:00.000Z', null],
      ['2026-11-03T06:00:00.000Z', 7],
    ];
    const checks = days.map(([at, position]) => ({
      slotStart: at,
      checkedAt: at,
      position,
      url: null,
    }));
    // jsdom has no layout. A fixed-size outer container gives the chart's own one a real size.
    const { container } = render(
      <ResponsiveContainer width={600} height={300}>
        <RankingChart snapshots={checks} />
      </ResponsiveContainer>,
    );
    const chart = container.querySelector('.recharts-wrapper')!;
    const tooltip = () => container.querySelector('.recharts-tooltip-wrapper')?.textContent;

    // Left edge, middle and right edge of the plot. The whole text is compared, so an extra
    // line (once the raw timestamp, "Position : 1795…") fails the test.
    const hovers: [number, string][] = [
      [100, `${formatDateTime(days[0]![0])}Position : 3`],
      [337, `${formatDateTime(days[1]![0])}Position : Not in top 10`],
      [575, `${formatDateTime(days[2]![0])}Position : 7`],
    ];
    for (const [clientX, text] of hovers) {
      fireEvent.mouseMove(chart, { clientX, clientY: 150 });
      await waitFor(() => expect(tooltip()).toBe(text));
    }
  });

  it('chart summary handles no ranking at all', () => {
    expect(chartSummary([snapshots[1]!])).toBe(
      'Ranking position over 1 check: latest not in the top 10, never in the top 10.',
    );
  });

  it('localDayRange leaves empty bounds out', () => {
    expect(localDayRange('', '')).toEqual({ from: undefined, to: undefined });
  });

  it('the dashboard shows recent scans and keywords', async () => {
    loggedIn();
    keywordList([keyword({ term: 'dashboard keyword' })]);
    server.use(http.get(`${API}/scans`, () => HttpResponse.json({ items: [], nextCursor: null })));
    renderApp('/');
    expect(await screen.findByText('dashboard keyword')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('No scans yet')).toBeInTheDocument());
  });
});

describe('first rank check', () => {
  it('the keywords page refreshes until a new keyword has its first result', async () => {
    loggedIn();
    const fresh = keyword({
      term: 'fresh keyword',
      createdAt: new Date().toISOString(),
      lastCheckedAt: null,
      lastPosition: null,
    });
    let calls = 0;
    server.use(
      http.get(`${API}/keywords`, () => {
        calls++;
        const checked = { ...fresh, lastCheckedAt: new Date().toISOString(), lastPosition: 3 };
        return HttpResponse.json({ items: [calls === 1 ? fresh : checked] });
      }),
    );
    renderApp('/keywords');

    const table = await screen.findByRole('table');
    expect(within(table).getByText('Not checked yet')).toBeInTheDocument();
    expect(await within(table).findByText('Position 3', {}, { timeout: 8000 })).toBeInTheDocument();
  });

  it('polls only while a recent keyword is still waiting for its first check', () => {
    const now = Date.parse('2026-12-23T09:00:00Z');
    const waiting = keyword({ createdAt: '2026-12-23T08:59:30Z', lastCheckedAt: null });
    const stale = keyword({ createdAt: '2026-12-23T08:50:00Z', lastCheckedAt: null });
    const checked = keyword({ createdAt: '2026-12-23T08:59:30Z' });
    expect(isAwaitingFirstCheck(waiting, now)).toBe(true);
    expect(isAwaitingFirstCheck(stale, now)).toBe(false); // skipped or failed: stop polling
    expect(isAwaitingFirstCheck(checked, now)).toBe(false);
    expect(keywordRefetchInterval(undefined)).toBe(false);
    expect(keywordRefetchInterval([checked])).toBe(false);
  });
});
