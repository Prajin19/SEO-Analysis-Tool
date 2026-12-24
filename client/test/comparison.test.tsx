import type { ComparisonResponse, Keyword } from '@seo/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { beforeAll, describe, expect, it } from 'vitest';
import { comparison, keyword, pageFacts } from './fixtures';
import { API, apiError, server } from './msw';
import { loggedIn, renderApp } from './render';

// The first import of the chart library is slow, and would otherwise count towards a test's wait.
beforeAll(async () => {
  await import('../src/pages/KeywordDetailPage');
}, 60_000);

/** Opens a keyword's page and returns its comparison section. */
async function open(stored: ComparisonResponse, k: Keyword = keyword()) {
  loggedIn();
  server.use(
    http.get(`${API}/keywords`, () => HttpResponse.json({ items: [k] })),
    http.get(`${API}/keywords/:id/rankings`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/keywords/:id/changes`, () =>
      HttpResponse.json({ pageUrl: k.pageUrl, firstScanAt: null, lastScanAt: null, items: [] }),
    ),
    http.get(`${API}/keywords/:id/comparison`, () => HttpResponse.json(stored)),
  );
  const { user } = renderApp(`/keywords/${k.id}`);
  const section = within(await screen.findByRole('region', { name: 'Why are they above me?' }));
  await waitFor(() => expect(section.queryByRole('status')).not.toBeInTheDocument());
  return { user, section };
}

/** POST answers with this; returns how often it was asked. */
function answerCompare(respond: () => Response | Promise<Response>) {
  const calls = { count: 0 };
  server.use(
    http.post(`${API}/keywords/:id/comparison`, () => {
      calls.count++;
      return respond();
    }),
  );
  return calls;
}

const row = (section: ReturnType<typeof within>, name: RegExp) =>
  within(section.getByRole('row', { name }));

describe('Why are they above me?', () => {
  it('compares only when asked, then shows the differences', async () => {
    const { user, section } = await open({ obstacle: null, comparison: null });
    let finish = () => {};
    const waiting = new Promise<void>((resolve) => (finish = resolve));
    const calls = answerCompare(async () => {
      await waiting;
      return HttpResponse.json({ obstacle: null, comparison: comparison() });
    });
    expect(calls.count).toBe(0);
    await user.click(section.getByRole('button', { name: 'Compare the pages' }));
    expect(section.getByRole('button', { name: 'Comparing…' })).toBeDisabled();
    expect(section.getByRole('status')).toHaveTextContent(/Reading the pages/);
    finish();

    const gaps = within(await section.findByRole('list', { name: 'What they have and you don’t' }));
    expect(gaps.getAllByRole('listitem')).toHaveLength(1);
    expect(gaps.getByRole('listitem')).toHaveTextContent(
      'Keyword in the main heading: 2 of the 2 pages we could read have it. Yours says “Welcome”.',
    );
    expect(section.getByRole('button', { name: 'Compare again' })).toBeEnabled();
    expect(calls.count).toBe(1);
  });

  it('puts the pages side by side, yours marked, with the reason a page couldn’t be read', async () => {
    const { section } = await open({ obstacle: null, comparison: comparison() });
    const yours = row(section, /example\.com\/shoes/);
    expect(yours.getByText('Your page')).toBeInTheDocument();
    expect(yours.getAllByRole('cell').map((cell) => cell.textContent)).toEqual([
      'Yes',
      'No',
      'Yes',
      'Yes',
      'Product',
      '640',
    ]);
    expect(row(section, /third\.com/).getByText((1850).toLocaleString())).toBeInTheDocument();
    expect(row(section, /second\.com/).getByRole('cell')).toHaveTextContent(
      /Couldn’t read this page: its site asks automated visitors to stay away/,
    );
  });

  it('says when it is from, and that differences aren’t reasons', async () => {
    const { section } = await open({ obstacle: null, comparison: comparison() });
    expect(section.getByText(/You were at 5 on .*23.* · compared .*24/)).toBeInTheDocument();
    expect(section.getByText(/differences, not proven reasons/)).toBeInTheDocument();
    expect(section.getByText(/not in these words/)).toBeInTheDocument();
  });

  it('names the structured data the others use, and says when a text is missing', async () => {
    const base = comparison();
    const { section } = await open({
      obstacle: null,
      comparison: comparison({
        yours: {
          ...base.yours,
          facts: pageFacts({ keywordInTitle: false, structuredData: [] }),
          texts: { title: null, heading: 'Best running shoes' },
        },
        gaps: [
          { feature: 'keywordInTitle', have: 2, read: 2 },
          { feature: 'structuredData', have: 2, read: 2 },
        ],
      }),
    });
    const [title, data] = section.getAllByRole('listitem');
    expect(title).toHaveTextContent(/Yours has no title/);
    expect(data).toHaveTextContent(/They use Product\. Yours has none/);
    expect(row(section, /example\.com\/shoes/).getByText('None')).toBeInTheDocument();
  });

  it.each([
    ['nothing is missing', {}, /has everything we check that most of them have/],
    [
      'too few pages could be read',
      { others: comparison().others.slice(0, 2) },
      /Only 1 of the pages above could be read/,
    ],
    [
      'your own page couldn’t be read',
      {
        yours: {
          ...comparison().yours,
          facts: null,
          texts: null,
          unreadable: 'no-text' as const,
        },
      },
      /We couldn’t read your page: .*JavaScript/,
    ],
  ])('explains an empty list: %s', async (_case, overrides, message) => {
    const { section } = await open({
      obstacle: null,
      comparison: comparison({ gaps: [], ...overrides }),
    });
    expect(section.getByText(message)).toBeInTheDocument();
    expect(section.queryByRole('list')).not.toBeInTheDocument();
  });

  it.each([
    ['not-checked', /after the next daily check/],
    ['at-the-top', /at position 1, so nothing is above you/],
    ['nothing-found', /found no pages to compare/],
    ['no-page', /Choose a watched page below/],
  ] as const)('explains instead of offering a button: %s', async (obstacle, message) => {
    const { section } = await open({ obstacle, comparison: null });
    expect(section.getByText(message)).toBeInTheDocument();
    expect(section.queryByRole('button')).not.toBeInTheDocument();
  });

  it('keeps showing an older comparison once you are first', async () => {
    const { section } = await open({ obstacle: 'at-the-top', comparison: comparison() });
    expect(section.getByText(/nothing is above you/)).toBeInTheDocument();
    expect(section.getByRole('table')).toBeInTheDocument();
    expect(section.queryByRole('button')).not.toBeInTheDocument();
  });

  it('says when the hourly limit is reached, and keeps the last result', async () => {
    const { user, section } = await open({ obstacle: null, comparison: comparison() });
    answerCompare(() =>
      apiError(429, 'RATE_LIMITED', 'Too many', { headers: { 'Retry-After': '1200' } }),
    );
    await user.click(section.getByRole('button', { name: 'Compare again' }));
    expect(await section.findByRole('alert')).toHaveTextContent(/Try again in 20 minutes/);
    expect(section.getByRole('table')).toBeInTheDocument();
  });

  it('shows why when a comparison has become impossible', async () => {
    const { user, section } = await open({ obstacle: null, comparison: null });
    answerCompare(() => {
      server.use(
        http.get(`${API}/keywords/:id/comparison`, () =>
          HttpResponse.json({ obstacle: 'at-the-top', comparison: null }),
        ),
      );
      return apiError(409, 'COMPARISON_NOT_POSSIBLE', 'There is nothing to compare yet');
    });
    await user.click(section.getByRole('button', { name: 'Compare the pages' }));
    expect(await section.findByText(/nothing is above you/)).toBeInTheDocument();
    expect(section.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('leads on to “Did my fix work?”, once a page is watched', async () => {
    const stored = { obstacle: null, comparison: comparison() };
    const { section } = await open(stored, keyword({ pageUrl: 'https://example.com/shoes' }));
    expect(section.getByRole('link', { name: /See if it worked/ })).toHaveAttribute(
      'href',
      '/changes',
    );
  });

  it('suggests watching the page when none is watched', async () => {
    const { section } = await open({ obstacle: null, comparison: comparison() });
    expect(section.queryByRole('link')).not.toBeInTheDocument();
    expect(section.getByText(/Watch your page below/)).toBeInTheDocument();
  });

  it('can be reached from the top of the page, above the long list of checks', async () => {
    await open({ obstacle: null, comparison: null });
    const link = screen.getByRole('link', { name: 'Why are they above me?' });
    expect(link).toHaveAttribute('href', '#why-above');
    expect(document.querySelector('#why-above')).toHaveTextContent('Why are they above me?');
  });

  it('offers to try again when it can’t be loaded', async () => {
    loggedIn();
    const k = keyword();
    server.use(
      http.get(`${API}/keywords`, () => HttpResponse.json({ items: [k] })),
      http.get(`${API}/keywords/:id/rankings`, () => HttpResponse.json({ items: [] })),
      http.get(`${API}/keywords/:id/comparison`, () => apiError(500, 'INTERNAL_ERROR', 'Oops')),
    );
    renderApp(`/keywords/${k.id}`);
    const section = within(await screen.findByRole('region', { name: 'Why are they above me?' }));
    expect(await section.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
