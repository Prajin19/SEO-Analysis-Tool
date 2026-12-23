import type { RankingSnapshot } from '@seo/shared';
import { screen, within } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';
import {
  ALGORITHM_UPDATES,
  UPDATES_CHECKED_ON,
  updateMarkers,
} from '../src/features/keywords/algorithmUpdates';
import { formatDay } from '../src/lib/format';
import { keyword } from './fixtures';
import { API, server } from './msw';
import { loggedIn, renderApp } from './render';
// App loads this page on demand. Importing it here first keeps that slow import (it includes the
// chart library) out of the tests' waiting time when the machine is busy.
import '../src/pages/KeywordDetailPage';

function checks(...times: string[]): RankingSnapshot[] {
  return times.map((at) => ({ slotStart: at, checkedAt: at, position: 4, url: null }));
}

describe('algorithm updates', () => {
  it('the list is in order, with real rollouts that had finished when it was checked', () => {
    const starts = ALGORITHM_UPDATES.map((u) => u.start);
    expect(starts).toEqual([...starts].sort());
    for (const { start, end } of ALGORITHM_UPDATES) {
      expect(Date.parse(start)).not.toBeNaN();
      expect(Date.parse(end)).not.toBeNaN();
      expect(start <= end && end <= UPDATES_CHECKED_ON).toBe(true);
    }
  });

  it('marks only updates that overlap the checks, cut to the time they cover', () => {
    const updates = [
      { name: 'before', start: '2026-01-01', end: '2026-01-04' },
      { name: 'started earlier', start: '2026-01-03', end: '2026-01-06' },
      { name: 'inside', start: '2026-01-07', end: '2026-01-07' },
      { name: 'after', start: '2026-01-11', end: '2026-01-12' },
    ];
    const snapshots = checks('2026-01-10T12:00:00.000Z', '2026-01-05T12:00:00.000Z');
    expect(updateMarkers(snapshots, updates)).toEqual([
      {
        ...updates[1],
        number: 1,
        from: Date.parse('2026-01-05T12:00:00Z'),
        to: Date.parse('2026-01-06T23:59:59Z'),
      },
      {
        ...updates[2],
        number: 2,
        from: Date.parse('2026-01-07T00:00:00Z'),
        to: Date.parse('2026-01-07T23:59:59Z'),
      },
    ]);
    expect(updateMarkers([], updates)).toEqual([]);
  });

  function showHistory(snapshots: RankingSnapshot[]) {
    loggedIn();
    const k = keyword();
    server.use(
      http.get(`${API}/keywords`, () => HttpResponse.json({ items: [k] })),
      http.get(`${API}/keywords/:id/rankings`, () => HttpResponse.json({ items: snapshots })),
    );
    return renderApp(`/keywords/${k.id}`);
  }

  it('names the updates under the chart, and stays hidden when the period changes', async () => {
    const { user } = showHistory(checks('2026-12-20T06:00:00.000Z', '2026-12-05T06:00:00.000Z'));

    const list = await screen.findByRole('list', { name: 'Google updates' });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      `December 2026 core update (${formatDay('2026-12-02')} – ${formatDay('2026-12-18')})`,
      `December 2026 spam update (${formatDay('2026-12-08')} – ${formatDay('2026-12-09')})`,
    ]);

    await user.click(screen.getByRole('checkbox', { name: 'Show Google updates (2)' }));
    expect(screen.queryByRole('list', { name: 'Google updates' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '7 days' }));
    expect(await screen.findByRole('checkbox', { name: /Show Google updates/ })).not.toBeChecked();
  });

  it('says so when no update falls in the dates shown', async () => {
    showHistory(checks('2026-11-29T06:00:00.000Z', '2026-11-28T06:00:00.000Z'));
    expect(await screen.findByText(/No Google ranking updates listed/)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });
});
