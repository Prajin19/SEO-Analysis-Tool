import { screen, within } from '@testing-library/react';
import { HttpResponse, delay, http } from 'msw';
import { describe, expect, it } from 'vitest';
import { completedScan, RESULT, scanSummary } from './fixtures';
import { API, apiError, server } from './msw';
import { loggedIn, renderApp } from './render';

describe('new scan', () => {
  it('shows a loading state while the synchronous scan runs, then opens the result', async () => {
    loggedIn();
    const scan = completedScan();
    let body: unknown;
    server.use(
      http.post(`${API}/scans`, async ({ request }) => {
        body = await request.json();
        await delay(100);
        return HttpResponse.json(scan, { status: 201 });
      }),
    );
    const { user } = renderApp('/scans/new');

    await user.type(await screen.findByLabelText('Page URL'), 'https://example.com/');
    await user.click(screen.getByRole('button', { name: 'Scan page' }));

    expect(screen.getByRole('button', { name: 'Scanning…' })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent(/usually takes a few seconds/);
    expect(await screen.findByRole('heading', { name: 'Scan result' })).toBeInTheDocument();
    expect(body).toEqual({ url: 'https://example.com/' });
  });

  it('checks the URL before sending', async () => {
    loggedIn();
    const { user } = renderApp('/scans/new');
    await user.type(await screen.findByLabelText('Page URL'), 'example.com');
    await user.click(screen.getByRole('button', { name: 'Scan page' }));
    expect(screen.getByText('Url must be an absolute http(s) URL.')).toBeInTheDocument();
  });

  it('a rate limit shows when to try again', async () => {
    loggedIn();
    server.use(
      http.post(`${API}/scans`, () =>
        apiError(429, 'RATE_LIMITED', 'Too many requests', { headers: { 'Retry-After': '1800' } }),
      ),
    );
    const { user } = renderApp('/scans/new');
    await user.type(await screen.findByLabelText('Page URL'), 'https://example.com/');
    await user.click(screen.getByRole('button', { name: 'Scan page' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again in 30 minutes.');
  });

  it('a failed scan opens its result, explained in plain language', async () => {
    loggedIn();
    const failed = completedScan({
      scanStatus: 'failed',
      result: null,
      scanError: { code: 'BLOCKED_ADDRESS', message: 'Blocked' },
    });
    server.use(
      http.post(`${API}/scans`, () => HttpResponse.json(failed, { status: 201 })),
      http.get(`${API}/scans/:id`, () => HttpResponse.json(failed)),
    );
    const { user } = renderApp('/scans/new');
    await user.type(await screen.findByLabelText('Page URL'), 'http://10.0.0.1/');
    await user.click(screen.getByRole('button', { name: 'Scan page' }));

    expect(await screen.findByRole('heading', { name: 'The scan failed' })).toBeInTheDocument();
    expect(screen.getByText(/private or internal network/)).toBeInTheDocument();
    expect(screen.getByText('BLOCKED_ADDRESS')).toBeInTheDocument();
  });
});

describe('scan history', () => {
  it('loads more with the cursor, and filters by hostname through the URL', async () => {
    loggedIn();
    const first = Array.from({ length: 2 }, (_, i) =>
      scanSummary({ url: `https://a.example/${i}` }),
    );
    const second = [scanSummary({ url: 'https://a.example/older' })];
    const requests: string[] = [];
    server.use(
      http.get(`${API}/scans`, ({ request }) => {
        const url = new URL(request.url);
        requests.push(url.search);
        if (url.searchParams.get('hostname') === 'b.example') {
          return HttpResponse.json({ items: [], nextCursor: null });
        }
        return url.searchParams.get('cursor')
          ? HttpResponse.json({ items: second, nextCursor: null })
          : HttpResponse.json({ items: first, nextCursor: first[1]!.id });
      }),
    );
    const { user } = renderApp('/scans');

    expect(await screen.findByText('https://a.example/0')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('https://a.example/older')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
    expect(requests[1]).toContain(`cursor=${first[1]!.id}`);

    await user.type(screen.getByLabelText('Filter by hostname'), 'B.Example');
    await user.click(screen.getByRole('button', { name: 'Filter' }));
    expect(await screen.findByText('No scans for b.example')).toBeInTheDocument();
    expect(requests.at(-1)).toContain('hostname=b.example');
  });

  it('shows an empty state and an error state', async () => {
    loggedIn();
    server.use(http.get(`${API}/scans`, () => HttpResponse.json({ items: [], nextCursor: null })));
    const empty = renderApp('/scans');
    expect(await screen.findByText('No scans yet')).toBeInTheDocument();
    empty.unmount();

    server.use(http.get(`${API}/scans`, () => HttpResponse.error()));
    renderApp('/scans');
    expect(await screen.findByRole('alert')).toHaveTextContent(/can't reach the server/i);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});

describe('scan detail', () => {
  it('the details view shows each section with its badge, the performance label and the report panel', async () => {
    loggedIn();
    const scan = completedScan();
    server.use(http.get(`${API}/scans/:id`, () => HttpResponse.json(scan)));
    renderApp(`/scans/${scan.id}?view=details`);

    const links = await screen.findByRole('region', { name: 'Links' });
    expect(within(links).getByText('Fail')).toBeInTheDocument(); // one broken link
    expect(within(links).getByText('https://example.com/gone')).toBeInTheDocument();
    expect(within(links).getByText(/Timed out/)).toBeInTheDocument(); // unverified, listed apart

    const images = screen.getByRole('region', { name: 'Images and alt text' });
    expect(within(images).getByText('Warning')).toBeInTheDocument();

    const title = screen.getByRole('region', { name: 'Title' });
    expect(within(title).getByText('Pass')).toBeInTheDocument();
    expect(within(title).getByText(RESULT.title.text!)).toBeInTheDocument();

    const perf = screen.getByRole('region', { name: 'Basic page-fetch performance' });
    expect(within(perf).getByText(/not Core Web Vitals/)).toBeInTheDocument();
    expect(within(perf).getByText('250 ms')).toBeInTheDocument();
    expect(within(perf).getByText('12.1 KB')).toBeInTheDocument();

    expect(screen.getByRole('region', { name: 'Report' })).toHaveTextContent(
      'made before reports existed',
    );
  });

  it('a scan of another user (404) shows a friendly error', async () => {
    loggedIn();
    server.use(http.get(`${API}/scans/:id`, () => apiError(404, 'NOT_FOUND', 'Scan not found')));
    renderApp('/scans/665f1c2e9b1d4a0012345678');
    expect(await screen.findByRole('alert')).toHaveTextContent(/belongs to another account/);
  });
});
