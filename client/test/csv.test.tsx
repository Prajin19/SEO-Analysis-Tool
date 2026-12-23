import type { RankingSnapshot } from '@seo/shared';
import { screen } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { rankingCsv, rankingCsvName } from '../src/features/keywords/rankingCsv';
import * as csv from '../src/lib/csv';
import { keyword } from './fixtures';
import { API, server } from './msw';
import { loggedIn, renderApp } from './render';
// App loads this page on demand. Importing it here first keeps that slow import (it includes the
// chart library) out of the tests' waiting time when the machine is busy.
import '../src/pages/KeywordDetailPage';

const { toCsv } = csv;
const HEADER = 'Keyword,Domain,Country,Checked at (UTC),Position,In top 10,Ranking page\r\n';

/** Newest first, as the API returns them. */
const SNAPSHOTS: RankingSnapshot[] = [
  {
    slotStart: '2026-12-23T06:00:00.000Z',
    checkedAt: '2026-12-23T06:05:00.000Z',
    position: 2,
    url: 'https://example.com/a,b',
  },
  {
    slotStart: '2026-12-22T06:00:00.000Z',
    checkedAt: '2026-12-22T06:05:00.000Z',
    position: null,
    url: null,
  },
];

const ROWS =
  'best running shoes,example.com,US,2026-12-23T06:05:00.000Z,2,yes,"https://example.com/a,b"\r\n' +
  'best running shoes,example.com,US,2026-12-22T06:05:00.000Z,,no,\r\n';

afterEach(() => vi.restoreAllMocks());

describe('toCsv', () => {
  it('quotes commas, quotes and line breaks, and leaves null empty', () => {
    expect(
      toCsv(
        ['a', 'b'],
        [
          ['x,y', 'say "hi"'],
          ['line\nbreak', null],
        ],
      ),
    ).toBe('a,b\r\n"x,y","say ""hi"""\r\n"line\nbreak",\r\n');
  });

  it.each([
    ['=1+1', "'=1+1"],
    ['+1', "'+1"],
    ['-1', "'-1"],
    ['@SUM(A1)', "'@SUM(A1)"],
    ['  =1+1', "'  =1+1"],
    ['\t=1+1', "'\t=1+1"],
    ['=HYPERLINK("http://evil.example","x")', `"'=HYPERLINK(""http://evil.example"",""x"")"`],
  ])('neutralizes the formula %j', (value, cell) => {
    expect(toCsv(['h'], [[value]])).toBe(`h\r\n${cell}\r\n`);
  });

  it('leaves numbers and ordinary text alone', () => {
    expect(toCsv(['h'], [[-5, 'a-b = c', 'https://example.com/?a=1']])).toBe(
      'h\r\n-5,a-b = c,https://example.com/?a=1\r\n',
    );
  });
});

describe('ranking export', () => {
  it('has one row per check, with no invented position outside the top 10', () => {
    expect(rankingCsv(keyword(), SNAPSHOTS)).toBe(HEADER + ROWS);
  });

  it.each([
    ['Best running shoes!', 'ranking-best-running-shoes-2026-12-22-to-2026-12-23.csv'],
    ['../café/靴', 'ranking-café-靴-2026-12-22-to-2026-12-23.csv'],
    ['???', 'ranking-2026-12-22-to-2026-12-23.csv'],
  ])('names the file for %j', (term, name) => {
    expect(rankingCsvName(term, SNAPSHOTS)).toBe(name);
  });

  it('the button downloads the checks shown', async () => {
    const download = vi.spyOn(csv, 'downloadCsv').mockImplementation(() => {});
    loggedIn();
    const k = keyword();
    server.use(
      http.get(`${API}/keywords`, () => HttpResponse.json({ items: [k] })),
      http.get(`${API}/keywords/:id/rankings`, () => HttpResponse.json({ items: SNAPSHOTS })),
    );
    const { user } = renderApp(`/keywords/${k.id}`);

    await user.click(await screen.findByRole('button', { name: 'Download CSV' }));
    expect(download).toHaveBeenCalledExactlyOnceWith(
      'ranking-best-running-shoes-2026-12-22-to-2026-12-23.csv',
      HEADER + ROWS,
    );
  });
});
