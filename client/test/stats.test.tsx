import type { RankingSnapshot } from '@seo/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';
import { parsePeriod, periodStartDay } from '../src/features/keywords/periods';
import {
  averagePosition,
  compareChanges,
  describeChange,
  historyStats,
  keywordStats,
  rankChange,
} from '../src/features/keywords/rankStats';
import { completedScan, keyword, scanSummary } from './fixtures';
import { API, apiError, server } from './msw';
import { loggedIn, renderApp } from './render';
// App loads this page on demand. Importing it here first keeps that slow import (it includes the
// chart library) out of the tests' waiting time when the machine is busy.
import '../src/pages/KeywordDetailPage';

/** Newest first, six hours apart. */
function history(...positions: (number | null)[]): RankingSnapshot[] {
  return positions.map((position, i) => {
    const at = new Date(Date.UTC(2026, 10, 29, 12) - i * 6 * 3_600_000).toISOString();
    return { slotStart: at, checkedAt: at, position, url: null };
  });
}

/** The tile with this label, inside the named summary. */
async function tile(summary: string, label: string) {
  const region = await screen.findByRole('region', { name: summary });
  return within(region).getByText(label).closest('div')!;
}

describe('rankStats', () => {
  it('averages only known positions', () => {
    expect(averagePosition([2, null, 5])).toBe(3.5);
    expect(averagePosition([null, null])).toBeNull();
    expect(averagePosition([])).toBeNull();
  });

  it.each([
    [8, 3, 'Up 5', 'pass'],
    [3, 8, 'Down 5', 'fail'],
    [3, 3, 'No change', null],
    [null, 9, 'Entered top 10', 'pass'],
    [9, null, 'Dropped out', 'fail'],
    [null, null, 'Not in top 10', null],
  ])('describes a change from %s to %s as "%s"', (from, to, text, tone) => {
    expect(describeChange(rankChange(from, to))).toEqual({ text, tone });
  });

  it('summarizes a history from oldest to newest', () => {
    expect(historyStats(history(2, null, 7))).toMatchObject({
      checks: 3,
      rankedChecks: 2,
      latest: 2,
      best: 2,
      average: 4.5,
      change: { kind: 'moved', places: 5 },
    });
    expect(historyStats(history(4))?.change).toBeNull();
    expect(historyStats([])).toBeNull();
  });

  it('counts only keywords that have been checked', () => {
    const unchecked = keyword({ lastCheckedAt: null, lastPosition: null });
    const outside = keyword({ lastPosition: null });
    expect(keywordStats([keyword(), outside, unchecked])).toEqual({
      checked: 2,
      inTop10: 1,
      average: 3,
    });
  });
});

describe('dashboard tiles', () => {
  function dashboard(scans: ReturnType<typeof scanSummary>[], keywords = [keyword()]) {
    loggedIn();
    server.use(
      http.get(`${API}/scans`, () => HttpResponse.json({ items: scans, nextCursor: null })),
      http.get(`${API}/keywords`, () => HttpResponse.json({ items: keywords })),
    );
  }

  it('scores the newest completed scan and summarizes keywords', async () => {
    const failed = scanSummary({
      scanStatus: 'failed',
      scanError: { code: 'TIMEOUT', message: 'Timed out' },
    });
    const summary = scanSummary();
    const scan = completedScan(summary);
    dashboard([failed, summary], [keyword(), keyword({ lastPosition: null })]);
    const requested: unknown[] = [];
    server.use(
      http.get(`${API}/scans/:id`, ({ params }) => {
        requested.push(params.id);
        return HttpResponse.json(scan);
      }),
    );
    renderApp('/');

    // The fixture page scores 80 (see dashboard.test.tsx).
    expect(await screen.findByText(/of 100, needs work/)).toBeInTheDocument();
    expect(await tile('Summary', 'Latest scan score')).toHaveTextContent('80');
    expect(requested).toEqual([scan.id]);
    expect(await tile('Summary', 'Keywords tracked')).toHaveTextContent('2of 3 allowed');
    expect(await tile('Summary', 'In the top 10')).toHaveTextContent('1of 2 checked');
    expect(await tile('Summary', 'Average position')).toHaveTextContent('3.0');
  });

  it('explains empty tiles for a new account', async () => {
    dashboard([], []);
    renderApp('/');
    expect(await screen.findByText('No recent completed scan')).toBeInTheDocument();
    expect(await screen.findByText('No checks yet')).toBeInTheDocument();
  });

  it('keeps the rest of the page when the scan behind the score fails to load', async () => {
    dashboard([scanSummary()]);
    server.use(http.get(`${API}/scans/:id`, () => apiError(500, 'INTERNAL', 'Oops')));
    renderApp('/');
    expect(await screen.findByText('Couldn’t load the scan')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Recent scans' })).toBeInTheDocument();
  });
});

describe('ranking history tiles', () => {
  it('summarizes the checks shown', async () => {
    loggedIn();
    const k = keyword();
    server.use(
      http.get(`${API}/keywords`, () => HttpResponse.json({ items: [k] })),
      http.get(`${API}/keywords/:id/rankings`, () =>
        HttpResponse.json({ items: history(2, null, 7) }),
      ),
    );
    renderApp(`/keywords/${k.id}`);

    expect(await tile('Ranking summary', 'Latest position')).toHaveTextContent('2');
    expect(await tile('Ranking summary', 'Average position')).toHaveTextContent(
      '4.52 of 3 checks in the top 10',
    );
    expect(await tile('Ranking summary', 'Change')).toHaveTextContent('Up 5');
  });
});

describe('periods', () => {
  it('counts back whole local days, across months and years', () => {
    expect(periodStartDay(7, new Date(2026, 11, 23, 0, 30))).toBe('2026-12-16');
    expect(periodStartDay(30, new Date(2027, 0, 5, 23, 59))).toBe('2026-12-06');
  });

  it('falls back to 30 days for an unknown value', () => {
    expect(parsePeriod('7')).toBe(7);
    expect(parsePeriod('8')).toBe(30);
    expect(parsePeriod(null)).toBe(30);
  });
});

describe('compareChanges', () => {
  const entered = rankChange(null, 9);
  const up = rankChange(8, 3);
  const down = rankChange(3, 4);
  const dropped = rankChange(9, null);

  it('puts unknown changes last in both directions', () => {
    const mixed = [null, dropped, up, entered, down];
    const sorted = (direction: 'ascending' | 'descending') =>
      [...mixed].sort((a, b) => compareChanges(a, b, direction));
    expect(sorted('descending')).toEqual([entered, up, down, dropped, null]);
    expect(sorted('ascending')).toEqual([dropped, down, up, entered, null]);
    expect(compareChanges(entered, entered, 'descending')).toBe(0);
  });
});

describe('ranking changes on the keywords page', () => {
  const loser = keyword({ term: 'loser' });
  const fresh = keyword({ term: 'fresh', lastCheckedAt: null, lastPosition: null });
  const winner = keyword({ term: 'winner' });
  const histories = new Map([
    [loser.id, history(8, 3)],
    [winner.id, history(3, 8)],
  ]);
  let requests: { id: string; from: string | null }[];

  function showKeywords(route = '/keywords') {
    requests = [];
    loggedIn();
    server.use(
      http.get(`${API}/keywords`, () => HttpResponse.json({ items: [loser, fresh, winner] })),
      http.get(`${API}/keywords/:id/rankings`, ({ params, request }) => {
        const id = String(params.id);
        requests.push({ id, from: new URL(request.url).searchParams.get('from') });
        return HttpResponse.json({ items: histories.get(id) ?? [] });
      }),
    );
    return renderApp(route);
  }
  const order = () => screen.getAllByRole('rowheader').map((cell) => cell.textContent);
  const fromIso = (days: 7 | 30) => new Date(`${periodStartDay(days)}T00:00:00`).toISOString();

  it('shows each change and sorts by biggest gain, then biggest loss', async () => {
    const { user } = showKeywords();
    expect(await screen.findByText('Up 5')).toBeInTheDocument();
    expect(await screen.findByText('Down 5')).toBeInTheDocument();
    expect(screen.getByText('Not enough checks')).toBeInTheDocument();
    expect(order()).toEqual(['loser', 'fresh', 'winner']);
    // A keyword without a check has no history to ask for.
    expect(requests.map((r) => r.id).sort()).toEqual([loser.id, winner.id].sort());

    const header = screen.getByRole('columnheader', { name: /Change/ });
    expect(header).toHaveAttribute('aria-sort', 'none');
    await user.click(within(header).getByRole('button'));
    expect(order()).toEqual(['winner', 'loser', 'fresh']);
    expect(header).toHaveAttribute('aria-sort', 'descending');
    await user.click(within(header).getByRole('button'));
    expect(order()).toEqual(['loser', 'winner', 'fresh']);
  });

  it('loads the chosen period and links to the same range', async () => {
    const { user } = showKeywords();
    await screen.findByText('Up 5');
    expect(requests.every((r) => r.from === fromIso(30))).toBe(true);

    await user.click(screen.getByRole('button', { name: '7 days' }));
    expect(await screen.findByText('Up 5')).toBeInTheDocument();
    expect(requests.at(-1)?.from).toBe(fromIso(7));

    await user.click(screen.getByRole('link', { name: 'winner' }));
    expect(await screen.findByRole('region', { name: 'Ranking summary' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '7 days' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('From')).toHaveValue(periodStartDay(7));

    await user.click(screen.getByRole('button', { name: '30 days' }));
    expect(screen.getByLabelText('From')).toHaveValue(periodStartDay(30));
    await waitFor(() => expect(requests.at(-1)?.from).toBe(fromIso(30)));
  });

  it('a failed history only affects its own cell', async () => {
    showKeywords();
    server.use(
      http.get(`${API}/keywords/${loser.id}/rankings`, () => apiError(500, 'INTERNAL', 'Oops')),
    );
    expect(await screen.findByText('Couldn’t load')).toBeInTheDocument();
    expect(await screen.findByText('Up 5')).toBeInTheDocument();
  });
});
