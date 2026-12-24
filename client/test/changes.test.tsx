import type { JudgedChange, Keyword, RankingSnapshot } from '@seo/shared';
import { render, screen, within } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { ResponsiveContainer } from 'recharts';
import { beforeEach, describe, expect, it } from 'vitest';
import '../src/pages/ChangesPage';
import '../src/pages/KeywordDetailPage';
import { changeMarkers } from '../src/features/changes/changeMarkers';
import { describeVerdict } from '../src/features/changes/verdictText';
import { RankingChart } from '../src/features/keywords/RankingChart';
import { formatDate } from '../src/lib/format';
import { judgedChange, keyword } from './fixtures';
import { API, apiError, server } from './msw';
import { loggedIn, renderApp } from './render';

const PAGE = 'https://example.com/shoes';
const conclusive = judgedChange().verdict as Extract<JudgedChange['verdict'], { final: boolean }>;

/** One check a day, newest first, like the API. */
function checks(from: string, days: number, position = 5): RankingSnapshot[] {
  return Array.from({ length: days }, (_, i) => {
    const checkedAt = new Date(Date.parse(from) + i * 86_400_000).toISOString();
    return { slotStart: checkedAt, checkedAt, position, url: PAGE };
  }).reverse();
}

function serve(entries: [Keyword, JudgedChange[]][]) {
  server.use(
    http.get(`${API}/keywords`, () => HttpResponse.json({ items: entries.map(([k]) => k) })),
    http.get(`${API}/keywords/:id/changes`, ({ params }) => {
      const [k, items] = entries.find(([one]) => one.id === params.id)!;
      return HttpResponse.json({
        pageUrl: k.pageUrl,
        firstScanAt: '2026-10-01T01:00:00.000Z',
        lastScanAt: '2026-11-29T01:00:00.000Z',
        items,
      });
    }),
  );
}

beforeEach(() => {
  loggedIn();
  server.use(
    http.get(`${API}/keywords/:id/rankings`, () =>
      HttpResponse.json({ items: checks('2026-10-05T02:00:00.000Z', 32) }),
    ),
  );
});

describe('describeVerdict', () => {
  const now = new Date('2026-10-25T01:00:00.000Z');
  const say = (verdict: JudgedChange['verdict']) => describeVerdict(judgedChange({ verdict }), now);

  it('says what happened after the change, never because of it', () => {
    expect(say(conclusive)).toEqual({
      label: 'Improved after the change',
      tone: 'pass',
      detail: 'The typical position went from 8 to 5.',
    });
    expect(say({ ...conclusive, kind: 'worsened', before: 4, after: null })).toMatchObject({
      label: 'Got worse after the change',
      tone: 'fail',
      detail: 'The typical position went from 4 to below the top 10.',
    });
  });

  it('explains why a small move doesn’t count', () => {
    expect(say({ ...conclusive, kind: 'no-clear-change', after: 7 })).toMatchObject({
      label: 'No clear change',
      detail:
        'The typical position went from 8 to 7. That is within the normal ups and downs of this keyword.',
    });
    expect(say({ ...conclusive, kind: 'no-clear-change', after: 8 }).detail).toBe(
      'The typical position stayed at 8.',
    );
  });

  it('says when the answer can still change', () => {
    expect(say({ ...conclusive, final: false }).detail).toMatch(
      /This can still change: more days are being added\.$/,
    );
  });

  it('says how long measuring still takes', () => {
    // Settling ends on Oct 23, so on Oct 25 two days are in and five are missing.
    expect(say({ kind: 'measuring', days: 2, daysNeeded: 7 })).toMatchObject({
      label: 'Still measuring',
      detail: '2 of 7 days checked. First answer in about 5 days.',
    });
    // Right after the edit, the settling days come on top.
    expect(
      describeVerdict(
        judgedChange({ verdict: { kind: 'measuring', days: 0, daysNeeded: 7 } }),
        new Date('2026-10-20T01:00:00.000Z'),
      ).detail,
    ).toBe('0 of 7 days checked. First answer in about 10 days.');
  });

  it.each([
    ['google-update', /Google/],
    ['other-change', /changed again/],
    ['too-few-checks', /Too few/],
    ['change-date-unclear', /when/],
    ['not-in-top-10', /top 10/],
    ['updates-not-checked', /list of Google updates/],
  ] as const)('gives the reason %s in words', (reason, words) => {
    const { label, detail } = say({ kind: 'cant-tell', reason });
    expect(label).toBe('Can’t tell');
    expect(detail).toMatch(words);
  });
});

describe('changeMarkers', () => {
  it('letters the changes inside the chart, oldest first', () => {
    const newer = judgedChange({ seenAt: '2026-10-25T01:00:00.000Z' });
    const older = judgedChange({ seenAt: '2026-10-10T01:00:00.000Z' });
    const outside = judgedChange({ seenAt: '2026-09-01T01:00:00.000Z' });
    const markers = changeMarkers([newer, older, outside], checks('2026-10-05T02:00:00.000Z', 30));
    expect(markers.map(({ letter, change }) => [letter, change])).toEqual([
      ['A', older],
      ['B', newer],
    ]);
    expect(changeMarkers([newer], [])).toEqual([]);
  });

  it('are drawn on the chart, apart from the Google updates’ numbers', () => {
    const snapshots = checks('2026-10-05T02:00:00.000Z', 30);
    const { container } = render(
      <ResponsiveContainer width={600} height={300}>
        <RankingChart
          snapshots={snapshots}
          changes={changeMarkers([judgedChange()], snapshots)}
          compared={conclusive.compared}
        />
      </ResponsiveContainer>,
    );
    const labels = [...container.querySelectorAll('.recharts-label')].map((l) => l.textContent);
    expect(labels).toEqual(expect.arrayContaining(['A', 'Before', 'After']));
  });
});

describe('Changes page', () => {
  it('shows what changed, the verdict, and the other keywords as context', async () => {
    const shoes = keyword({ term: 'running shoes', pageUrl: PAGE });
    serve([
      [
        shoes,
        [
          judgedChange({
            changes: [
              { field: 'title', from: 'Shoes', to: 'Running shoes for beginners' },
              { field: 'metaDescription', from: null, to: 'All about shoes' },
              { field: 'brokenLinks', from: '2', to: '0' },
            ],
            otherKeywords: [{ term: 'boots', before: 6, after: 6 }],
          }),
        ],
      ],
      [keyword({ term: 'no page' }), []],
    ]);
    renderApp('/changes');

    const card = await screen.findByRole('article', { name: 'example.com/shoes' });
    expect(within(card).getByText('Improved after the change')).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: 'running shoes' })).toHaveAttribute(
      'href',
      `/keywords/${shoes.id}`,
    );
    expect(card).toHaveTextContent(`Changed ${formatDate('2026-10-20T01:00:00.000Z')}`);
    const edits = within(within(card).getByRole('list', { name: 'What changed' }));
    expect(edits.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Title: Shoes changed to Running shoes for beginners',
      'Meta description: none changed to All about shoes',
      'Broken links: 2 changed to 0',
    ]);
    expect(card).toHaveTextContent('Over the same days, “boots” stayed at 6.');
    expect(await within(card).findByRole('img', { name: /Ranking position/ })).toBeInTheDocument();
  });

  it('puts the newest change first across keywords, with no chart where there is no comparison', async () => {
    const waiting = judgedChange({
      seenAt: '2026-11-28T01:00:00.000Z',
      verdict: { kind: 'measuring', days: 0, daysNeeded: 7 },
    });
    serve([
      [keyword({ pageUrl: 'https://example.com/old' }), [judgedChange()]],
      [keyword({ pageUrl: 'https://example.com/new' }), [waiting]],
    ]);
    renderApp('/changes');
    const cards = await screen.findAllByRole('article');
    expect(cards.map((c) => within(c).getByRole('heading').textContent)).toEqual([
      'example.com/new',
      'example.com/old',
    ]);
    expect(within(cards[0]!).queryByRole('img')).not.toBeInTheDocument();
  });

  it('explains how to start when no page is watched', async () => {
    serve([[keyword(), []]]);
    renderApp('/changes');
    expect(await screen.findByText('No watched pages yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Choose a keyword' })).toHaveAttribute(
      'href',
      '/keywords',
    );
  });

  it('says so when watched pages haven’t changed', async () => {
    serve([[keyword({ pageUrl: PAGE }), []]]);
    renderApp('/changes');
    expect(await screen.findByText('No changes found yet')).toBeInTheDocument();
    expect(screen.getByText('example.com/shoes')).toBeInTheDocument();
  });

  it('still shows the other keywords’ changes when one fails to load', async () => {
    const [good, bad] = [keyword({ pageUrl: PAGE }), keyword({ term: 'broken', pageUrl: PAGE })];
    serve([
      [good, [judgedChange()]],
      [bad, []],
    ]);
    server.use(
      http.get(`${API}/keywords/${bad.id}/changes`, () => apiError(500, 'INTERNAL_ERROR', 'Oops')),
    );
    renderApp('/changes');
    expect(await screen.findByRole('article')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('broken');
  });
});

describe('changes on the keyword’s page', () => {
  it('lists the lettered changes under the chart', async () => {
    const k = keyword({ pageUrl: PAGE });
    serve([[k, [judgedChange()]]]);
    renderApp(`/keywords/${k.id}`);
    const list = await screen.findByRole('list', { name: 'Changes to the watched page' });
    expect(within(list).getByRole('listitem')).toHaveTextContent(
      `A Title (${formatDate('2026-10-20T01:00:00.000Z')}): improved after the change`,
    );
    expect(screen.getByRole('link', { name: 'See what changed' })).toHaveAttribute(
      'href',
      '/changes',
    );
  });
});
