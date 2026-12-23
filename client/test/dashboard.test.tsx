import { evaluateScan, scoreChecks, type ScanResult } from '@seo/shared';
import { screen, within } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  altCoverage,
  headingOutline,
  pageLinkSegments,
  ttfbRating,
} from '../src/features/scan/dashboard/MetricPanels';
import { sectionChartSummary } from '../src/features/scan/dashboard/SectionScoreChart';
import { percent } from '../src/features/scan/dashboard/StackedBar';
import { completedScan, RESULT } from './fixtures';
import { API, server } from './msw';
import { loggedIn, preloadDashboard, renderApp } from './render';

/**
 * The fixture page (RESULT) scores 80: every section passes except images (one image without
 * alt: a warning, −5) and links (one broken link: a fail, −15).
 */

function showScan(result: ScanResult | null = RESULT, path = '') {
  loggedIn();
  const scan = completedScan({ result });
  server.use(http.get(`${API}/scans/:id`, () => HttpResponse.json(scan)));
  return { scan, ...renderApp(`/scans/${scan.id}${path}`) };
}

/** RESULT with every check passing. */
function perfectResult(): ScanResult {
  return {
    ...RESULT,
    images: { ...RESULT.images, missingAlt: 0, withAlt: 2, missingAltExamples: [] },
    linkChecks: { checked: 3, ok: 3, broken: [], redirected: [], unverified: [] },
  };
}

describe('scan dashboard', () => {
  beforeAll(preloadDashboard, 60_000);

  it('is the default view: score, band and the score bands', async () => {
    showScan();
    const score = await screen.findByRole('region', { name: 'SEO score' });
    expect(score).toHaveTextContent('SEO score: 80 out of 100, needs work.');
    expect(within(score).getByText(/90\+ good/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('region', { name: 'Report' })).toBeInTheDocument();
  });

  it('lists fixes most important first, each with advice', async () => {
    showScan();
    const fixes = await screen.findByRole('region', { name: 'What to fix first (2)' });
    const items = within(fixes).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    // Links (weight 15) failing outranks images (weight 10) warning.
    expect(items[0]).toHaveTextContent('Links');
    expect(items[0]).toHaveTextContent('1 link is broken');
    expect(items[0]).toHaveTextContent('Fix: Update or remove the broken links');
    expect(within(items[0]!).getByText('Fail')).toBeInTheDocument();
    expect(items[1]).toHaveTextContent('Images and alt text');
    expect(items[1]).toHaveTextContent('Fix: Describe each image');
  });

  it('the section chart has a text summary and a table of points', async () => {
    const { user } = showScan();
    const sections = await screen.findByRole('region', { name: 'Score by section' });
    expect(within(sections).getByRole('img').getAttribute('aria-label')).toContain(
      'Links 0 of 15, Basic page-fetch performance 10 of 10',
    );
    await user.click(within(sections).getByText('Show as a table'));
    const row = within(sections).getByRole('row', { name: /Links/ });
    expect(row).toHaveTextContent('0 of 15');
    expect(within(row).getByText('Fail')).toBeInTheDocument();
  });

  it('shows link, image, heading and timing panels from the measurements', async () => {
    showScan();
    const links = await screen.findByRole('region', { name: 'Links' });
    expect(within(links).getByText('Internal').nextSibling).toHaveTextContent('2 links (67%)');
    expect(within(links).getByText('Broken (404/410)').nextSibling).toHaveTextContent(
      '1 link (33%)',
    );
    expect(within(links).getByText(/Checked 3 unique links/)).toBeInTheDocument();
    expect(within(links).getByText('https://example.com/gone')).toBeInTheDocument();

    const images = screen.getByRole('region', { name: 'Images and alt text' });
    expect(images).toHaveTextContent('50% of images have an alt attribute');
    expect(within(images).getByText('https://example.com/a.png')).toBeInTheDocument();

    const headings = screen.getByRole('region', { name: 'Heading outline' });
    expect(
      within(headings)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['H1', 'H2']);

    const timing = screen.getByRole('region', { name: 'Basic page-fetch timing' });
    expect(timing).toHaveTextContent('250 ms time to first byte: good');
    expect(timing).toHaveTextContent(/Not Core Web Vitals/);
    expect(within(timing).getByText('Downloading the HTML').nextSibling).toHaveTextContent(
      '150 ms',
    );
  });

  it('marks skipped heading levels in the outline', async () => {
    showScan({
      ...RESULT,
      headings: { ...RESULT.headings, levels: [1, 2, 4, 2], skips: [{ from: 2, to: 4 }] },
    });
    const headings = await screen.findByRole('region', { name: 'Heading outline' });
    expect(within(headings).getByText(/skips a level \(after H2\)/)).toBeInTheDocument();
  });

  it('a perfect page scores 100 with nothing to fix', async () => {
    showScan(perfectResult());
    expect(await screen.findByRole('region', { name: 'SEO score' })).toHaveTextContent(
      'SEO score: 100 out of 100, good.',
    );
    expect(screen.getByText(/Nothing to fix/)).toBeInTheDocument();
  });

  it('a page with no links, images or headings shows empty states', async () => {
    showScan({
      ...RESULT,
      images: { total: 0, missingAlt: 0, emptyAlt: 0, withAlt: 0, missingAltExamples: [] },
      links: { ...RESULT.links, total: 0, internal: 0, external: 0 },
      linkChecks: { checked: 0, ok: 0, broken: [], redirected: [], unverified: [] },
      headings: { total: 0, h1Count: 0, h1Texts: [], levels: [], skips: [], emptyCount: 0 },
    });
    expect(await screen.findByText('The page has no links.')).toBeInTheDocument();
    expect(screen.getByText('No links were checked.')).toBeInTheDocument();
    expect(screen.getByText('The page has no images.')).toBeInTheDocument();
    expect(screen.getByText('The page has no headings.')).toBeInTheDocument();
  });

  it('switches between the overview and the details through the URL', async () => {
    const { user } = showScan();
    await screen.findByRole('region', { name: 'SEO score' });

    await user.click(screen.getByRole('link', { name: 'Details' }));
    expect(await screen.findByRole('region', { name: 'Title' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'SEO score' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Details' })).toHaveAttribute('aria-current', 'page');

    await user.click(screen.getByRole('link', { name: 'Overview' }));
    expect(await screen.findByRole('region', { name: 'SEO score' })).toBeInTheDocument();
  });

  it('a failed scan has no dashboard or view switch', async () => {
    loggedIn();
    const failed = completedScan({
      scanStatus: 'failed',
      result: null,
      scanError: { code: 'TIMEOUT', message: 'Timed out' },
    });
    server.use(http.get(`${API}/scans/:id`, () => HttpResponse.json(failed)));
    renderApp(`/scans/${failed.id}`);
    expect(await screen.findByRole('heading', { name: 'The scan failed' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Scan views' })).not.toBeInTheDocument();
  });
});

describe('dashboard helpers', () => {
  it('headingOutline marks only jumps of more than one level down', () => {
    expect(headingOutline([1, 3, 2, 4, 4, 1, 2])).toEqual([
      { level: 1, skippedFrom: null },
      { level: 3, skippedFrom: 1 },
      { level: 2, skippedFrom: null },
      { level: 4, skippedFrom: 2 },
      { level: 4, skippedFrom: null },
      { level: 1, skippedFrom: null }, // going back up is fine
      { level: 2, skippedFrom: null },
    ]);
    expect(headingOutline([])).toEqual([]);
  });

  it('pageLinkSegments puts uncounted links in "Other"', () => {
    const links = { ...RESULT.links, total: 5 }; // 2 internal + 1 external counted
    expect(pageLinkSegments(links).at(-1)).toEqual({ label: 'Other', value: 2, tone: 'neutral' });
    expect(pageLinkSegments(RESULT.links).some((s) => s.label === 'Other')).toBe(false);
  });

  it.each([
    [0, 'good'],
    [800, 'good'],
    [801, 'needs-work'],
    [1800, 'needs-work'],
    [1801, 'slow'],
  ] as const)('ttfbRating(%i) is %s', (ms, rating) => {
    expect(ttfbRating(ms)).toBe(rating);
  });

  it('alt coverage counts decorative images as covered, and is 0 with no images', () => {
    expect(altCoverage({ ...RESULT.images, total: 4, withAlt: 2, emptyAlt: 1 })).toBe(75);
    expect(altCoverage({ ...RESULT.images, total: 0, withAlt: 0, emptyAlt: 0 })).toBe(0);
    expect(percent(1, 3)).toBe(33);
  });

  it('the chart summary lists every section', () => {
    const summary = sectionChartSummary(scoreChecks(evaluateScan(RESULT)));
    expect(summary).toBe(
      'Points earned by section: Title 15 of 15, Meta description 10 of 10, Headings 10 of 10, ' +
        'Canonical link 10 of 10, Images and alt text 5 of 10, Links 0 of 15, ' +
        'Basic page-fetch performance 10 of 10, Indexing and document 20 of 20.',
    );
  });
});
