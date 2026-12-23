import type { Report } from '@seo/shared';
import { screen, within } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { beforeAll, describe, expect, it } from 'vitest';
import { completedScan } from './fixtures';
import { API, server } from './msw';
import { loggedIn, preloadDashboard, renderApp } from './render';

const AI_REPORT: Report = {
  source: 'ai',
  model: 'gemini-test',
  fallbackReason: null,
  summary: 'The page is in fair shape. Fix the broken link first.',
  items: [
    {
      section: 'links',
      priority: 'high',
      title: 'One link is broken',
      explanation: 'Visitors hit a dead end.',
      fix: 'Update https://example.com/gone or remove it.',
    },
    {
      section: 'images',
      priority: 'low',
      title: 'An image has no alt text',
      explanation: 'Screen readers can’t describe it.',
      fix: 'Add alt text to a.png.',
    },
  ],
  generatedAt: '2026-11-29T06:00:05.000Z',
};

describe('scan report', () => {
  // The report shows under the dashboard, which is lazy-loaded: load it before the timed waits.
  beforeAll(preloadDashboard, 60_000);

  it('shows an AI report: source, summary and prioritized items', async () => {
    loggedIn();
    const scan = completedScan({ reportStatus: 'completed', report: AI_REPORT });
    server.use(http.get(`${API}/scans/:id`, () => HttpResponse.json(scan)));
    renderApp(`/scans/${scan.id}`);

    const panel = await screen.findByRole('region', { name: 'Report' });
    expect(panel).toHaveTextContent('Written by AI (gemini-test)');
    expect(panel).toHaveTextContent(AI_REPORT.summary);
    const items = within(panel).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('High priority');
    expect(items[0]).toHaveTextContent('One link is broken');
    expect(items[1]).toHaveTextContent('Low priority');
  });

  it('labels a rules-based fallback and says why', async () => {
    loggedIn();
    const report: Report = {
      ...AI_REPORT,
      source: 'rules',
      model: null,
      fallbackReason: 'AI_ERROR',
    };
    const scan = completedScan({ reportStatus: 'completed', report });
    server.use(http.get(`${API}/scans/:id`, () => HttpResponse.json(scan)));
    renderApp(`/scans/${scan.id}`);

    const panel = await screen.findByRole('region', { name: 'Report' });
    expect(panel).toHaveTextContent('Rules-based report');
    expect(panel).toHaveTextContent('The AI service was unavailable.');
  });

  it('polls while the report is pending and shows it when it is ready', async () => {
    loggedIn();
    const pending = completedScan({ reportStatus: 'pending' });
    const done = { ...pending, reportStatus: 'completed' as const, report: AI_REPORT };
    let calls = 0;
    server.use(
      http.get(`${API}/scans/:id`, () => HttpResponse.json(++calls === 1 ? pending : done)),
    );
    renderApp(`/scans/${pending.id}`);

    expect(await screen.findByText(/The report is queued/)).toBeInTheDocument();
    // The page polls every 2 s; the default 10 s wait covers a poll or two on a busy machine.
    expect(await screen.findByText(AI_REPORT.summary)).toBeInTheDocument();
    expect(calls).toBe(2);
  });

  it('says so when the report failed, without hiding the checks', async () => {
    loggedIn();
    const scan = completedScan({ reportStatus: 'failed' });
    server.use(http.get(`${API}/scans/:id`, () => HttpResponse.json(scan)));
    renderApp(`/scans/${scan.id}`);

    const panel = await screen.findByRole('region', { name: 'Report' });
    expect(panel).toHaveTextContent('couldn’t be generated');
    expect(screen.getByRole('region', { name: 'SEO score' })).toBeInTheDocument();
  });
});
