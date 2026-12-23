import { screen, within } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { USER } from './fixtures';
import { API, server } from './msw';
import { loggedIn, renderApp } from './render';

/** The sidebar/top-bar switch is only CSS (jsdom has no layout), so these cover the markup. */
describe('app shell', () => {
  beforeEach(() => {
    loggedIn();
    server.use(
      http.get(`${API}/scans`, () => HttpResponse.json({ items: [], nextCursor: null })),
      http.get(`${API}/keywords`, () => HttpResponse.json({ items: [] })),
    );
  });

  it('has one main navigation and marks only the current page', async () => {
    const { user } = renderApp('/scans');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    const current = () =>
      within(nav)
        .getAllByRole('link')
        .filter((link) => link.getAttribute('aria-current') === 'page')
        .map((link) => link.textContent);

    expect(within(nav).getAllByRole('link')).toHaveLength(4);
    expect(current()).toEqual(['Scan history']);

    await user.click(within(nav).getByRole('link', { name: 'Keywords' }));
    expect(await screen.findByRole('heading', { name: 'Keywords' })).toBeInTheDocument();
    expect(current()).toEqual(['Keywords']);
    expect(screen.getByRole('main')).toHaveFocus();
  });

  it('keeps the account and log out in the header, and a skip link to the page', async () => {
    renderApp('/');
    const header = await screen.findByRole('banner');
    expect(within(header).getByText(USER.email)).toBeInTheDocument();
    expect(within(header).getByRole('button', { name: 'Log out' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Skip to content' })).toHaveAttribute('href', '#main');
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main');
  });
});
