import type { Keyword } from '@seo/shared';
import { screen, waitFor } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';
import '../src/pages/KeywordDetailPage';
import { keyword } from './fixtures';
import { API, apiError, server } from './msw';
import { loggedIn, renderApp } from './render';

/** Opens a keyword's page; PUT requests are recorded and applied. */
function open(start: Keyword, rankingUrl: string | null = null) {
  loggedIn();
  let current = start;
  const sent: unknown[] = [];
  server.use(
    http.get(`${API}/keywords`, () => HttpResponse.json({ items: [current] })),
    http.get(`${API}/keywords/:id/rankings`, () =>
      HttpResponse.json({
        items: rankingUrl
          ? [
              {
                slotStart: '2026-11-29T06:00:00.000Z',
                checkedAt: '2026-11-29T06:05:00.000Z',
                position: 3,
                url: rankingUrl,
              },
            ]
          : [],
      }),
    ),
    http.get(`${API}/keywords/:id/changes`, () =>
      HttpResponse.json({
        pageUrl: current.pageUrl,
        firstScanAt: null,
        lastScanAt: null,
        items: [],
      }),
    ),
    http.put(`${API}/keywords/${start.id}/page`, async ({ request }) => {
      const body = (await request.json()) as { url: string | null };
      sent.push(body);
      current = { ...current, pageUrl: body.url };
      return HttpResponse.json(current);
    }),
  );
  return { sent, ...renderApp(`/keywords/${start.id}`) };
}

describe('the watched page of a keyword', () => {
  it('suggests the page that ranks, and starts watching it', async () => {
    const { user, sent } = open(keyword(), 'https://example.com/shoes');
    const input = await screen.findByLabelText('Page address');
    await waitFor(() => expect(input).toHaveValue('https://example.com/shoes'));
    await user.click(screen.getByRole('button', { name: 'Watch this page' }));

    expect(await screen.findByRole('button', { name: 'Stop watching' })).toBeInTheDocument();
    expect(sent).toEqual([{ url: 'https://example.com/shoes' }]);
    expect(screen.getByText(/scanned once a day/i)).toBeInTheDocument();
  });

  it('lets you clear the suggestion and type another page', async () => {
    const { user, sent } = open(keyword(), 'https://example.com/shoes');
    const input = await screen.findByLabelText('Page address');
    await waitFor(() => expect(input).toHaveValue('https://example.com/shoes'));
    await user.clear(input);
    expect(input).toHaveValue('');
    await user.type(input, 'https://example.com/boots');
    await user.click(screen.getByRole('button', { name: 'Watch this page' }));
    await waitFor(() => expect(sent).toEqual([{ url: 'https://example.com/boots' }]));
  });

  it('stops watching', async () => {
    const { user, sent } = open(keyword({ pageUrl: 'https://example.com/shoes' }));
    await user.click(await screen.findByRole('button', { name: 'Stop watching' }));
    expect(await screen.findByLabelText('Page address')).toBeInTheDocument();
    expect(sent).toEqual([{ url: null }]);
  });

  it('explains a wrong address before sending, and shows the server’s answer', async () => {
    const k = keyword();
    const { user, sent } = open(k);
    const input = await screen.findByLabelText('Page address');
    await user.type(input, 'shoes');
    await user.click(screen.getByRole('button', { name: 'Watch this page' }));
    expect(await screen.findByText('Url must be an absolute http(s) URL.')).toBeInTheDocument();
    expect(sent).toEqual([]);

    server.use(
      http.put(`${API}/keywords/${k.id}/page`, () =>
        apiError(400, 'VALIDATION_ERROR', 'The page must be on example.com'),
      ),
    );
    await user.clear(input);
    await user.type(input, 'https://other.com/');
    await user.click(screen.getByRole('button', { name: 'Watch this page' }));
    expect(await screen.findByText(/must be on example\.com/)).toBeInTheDocument();
  });
});
