import { VERDICT_RULES } from '@seo/shared';
import { screen, within } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEMO_NOW, demoKeywords } from '../src/features/demo/demoData';
import { API, apiError, server } from './msw';
import { loggedIn, loggedOut, renderApp } from './render';

// The first import of the chart library is slow, and would otherwise count towards a test's wait.
beforeAll(async () => {
  await import('../src/pages/DemoPage');
}, 60_000);

describe('sample data', () => {
  const changes = demoKeywords.flatMap((keyword) => keyword.changes);

  it('gets one of each kind of verdict from the real rules', () => {
    expect(changes.map(({ verdict }) => verdict.kind).sort()).toEqual([
      'cant-tell',
      'improved',
      'measuring',
      'no-clear-change',
      'worsened',
    ]);
    expect(changes.find(({ verdict }) => verdict.kind === 'cant-tell')?.verdict).toEqual({
      kind: 'cant-tell',
      reason: 'google-update',
    });
    expect(changes.find(({ verdict }) => verdict.kind === 'measuring')?.verdict).toMatchObject({
      daysNeeded: VERDICT_RULES.minDays,
    });
  });

  it('has no check or change after the demo’s own day', () => {
    const times = demoKeywords.flatMap(({ snapshots, changes: own }) => [
      ...snapshots.map((s) => Date.parse(s.checkedAt)),
      ...own.map((c) => Date.parse(c.seenAt)),
    ]);
    expect(Math.max(...times)).toBeLessThanOrEqual(DEMO_NOW.getTime());
  });
});

describe('Demo page', () => {
  it('shows the feature without an account, marked as sample data', async () => {
    loggedOut();
    const { paths } = renderApp('/demo');
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Did my fix work?');
    expect(screen.getByRole('note')).toHaveTextContent(/Sample data/);
    expect(screen.getByRole('note')).toHaveTextContent(/made up/);
    expect(paths).toEqual(['/demo']);

    const cards = screen.getAllByRole('article');
    expect(cards).toHaveLength(5);
    for (const label of [
      'Improved after the change',
      'Got worse after the change',
      'No clear change',
      'Can’t tell',
      'Still measuring',
    ]) {
      expect(cards.filter((card) => within(card).queryByText(label))).toHaveLength(1);
    }
    // Waiting time is counted from the demo's day, not from today.
    expect(screen.getByText(/First answer in about 5 days/)).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Changes to the watched page' })).toBeInTheDocument();
  });

  it('never links into pages that need an account, except to sign up or log in', async () => {
    loggedOut();
    renderApp('/demo');
    await screen.findByRole('heading', { level: 1 });
    const internal = screen
      .getAllByRole('link')
      .map((link) => link.getAttribute('href')!)
      .filter((href) => href.startsWith('/'));
    expect(new Set(internal)).toEqual(new Set(['/login', '/register']));
  });

  it('works while the server is down', async () => {
    server.use(http.get(`${API}/auth/me`, () => apiError(503, 'UNAVAILABLE', 'Down')));
    renderApp('/demo');
    expect(await screen.findAllByRole('article')).toHaveLength(5);
  });

  it('leads a logged-in user back to the app', async () => {
    loggedIn();
    server.use(http.get(`${API}/keywords`, () => HttpResponse.json({ items: [] })));
    renderApp('/demo');
    expect(await screen.findByRole('link', { name: 'Open the app' })).toHaveAttribute('href', '/');
    expect(screen.queryByRole('link', { name: 'Log in' })).not.toBeInTheDocument();
  });

  it.each(['/login', '/register'])('is offered on %s', async (path) => {
    loggedOut();
    renderApp(path);
    expect(await screen.findByRole('link', { name: 'See the demo' })).toHaveAttribute(
      'href',
      '/demo',
    );
  });
});
