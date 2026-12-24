import { afterEach, describe, expect, it } from 'vitest';
import type { Handler } from '../../server/test/net/testServer.js';
import { checkPages } from '../src/checkPages.js';
import type { Settings } from '../src/settings.js';
import { html, startSites, type Sites } from './sites.js';

let sites: Sites | undefined;
afterEach(() => sites?.close());

async function check(
  live: Record<string, Handler>,
  preview: Record<string, Handler>,
  settings: Partial<Settings> = {},
) {
  sites = await startSites(live, preview);
  return checkPages({
    liveUrl: sites.liveUrl,
    previewUrl: sites.previewUrl,
    pages: ['/shoes'],
    allowLocal: true,
    failOnNewProblems: false,
    ...settings,
  });
}
const redirect =
  (location: string): Handler =>
  (_req, res) =>
    res.writeHead(302, { Location: location }).end();
const text =
  (status: number): Handler =>
  (_req, res) =>
    res.writeHead(status, { 'Content-Type': 'text/plain' }).end('no');

describe('checkPages', () => {
  it('compares each page of the preview with the live one, in order', async () => {
    const pages = { '/': html(), '/shoes': html() };
    const checks = await check(
      pages,
      { ...pages, '/shoes': html({ body: '<p>No heading</p>' }) },
      { pages: ['/', '/shoes'] },
    );
    expect(checks).toMatchObject([
      { page: '/', kind: 'compared', added: [] },
      { page: '/shoes', kind: 'compared', added: [{ id: 'h1-missing' }] },
    ]);
  });

  it('checks a page that isn’t live yet on its own, even if the live 404 isn’t HTML', async () => {
    const checks = await check({}, { '/shoes': html({ body: '' }) });
    expect(checks).toMatchObject([{ kind: 'new-page', problems: [{ id: 'h1-missing' }] }]);
  });

  it('says so when the changed page fails, or when the live site does', async () => {
    expect(await check({ '/shoes': html() }, { '/shoes': text(500) })).toMatchObject([
      { kind: 'page-fails', status: 500 },
    ]);
    await sites?.close();
    expect(await check({ '/shoes': text(503) }, { '/shoes': html() })).toMatchObject([
      { kind: 'live-fails', status: 503 },
    ]);
  });

  it('doesn’t score a login page the preview leads to', async () => {
    const checks = await check(
      { '/shoes': html() },
      { '/shoes': redirect('/login'), '/login': html({ body: '' }) },
    );
    expect(checks).toEqual([
      { page: '/shoes', kind: 'other-page', address: `${sites!.previewUrl}/login` },
    ]);
  });

  it('accepts a redirect that the live page makes too', async () => {
    const site = { '/shoes': redirect('/en/shoes'), '/en/shoes': html() };
    expect(await check(site, site)).toMatchObject([{ kind: 'compared', added: [] }]);
  });

  it('reports a page it can’t read and carries on with the others', async () => {
    const json: Handler = (_req, res) =>
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    const checks = await check(
      { '/shoes': html(), '/data': html() },
      { '/shoes': html(), '/data': json },
      { pages: ['/data', '/shoes'] },
    );
    expect(checks).toMatchObject([
      { page: '/data', kind: 'unreadable', side: 'preview', code: 'NOT_HTML' },
      { page: '/shoes', kind: 'compared' },
    ]);
  });

  it('reaches this machine only when that is switched on', async () => {
    const page = { '/shoes': html() };
    expect(await check(page, page, { allowLocal: false })).toMatchObject([
      { kind: 'unreadable', side: 'preview', code: 'BLOCKED_ADDRESS' },
    ]);
    expect(sites!.preview.hits).toEqual([]);
  });

  it('still refuses private addresses when this machine is allowed', async () => {
    const trap = html({ body: '<h1>Shoes</h1><a href="http://169.254.169.254/">x</a>' });
    const checks = await check({ '/shoes': html() }, { '/shoes': trap });
    // Blocked links are "not verified", so they are no new problem.
    expect(checks).toMatchObject([{ kind: 'compared', added: [] }]);
  });

  it('sends the preview password to the preview only, not where it redirects or links to', async () => {
    const seen: string[] = [];
    const spy =
      (name: string, next: Handler): Handler =>
      (req, res) => {
        if (req.headers['x-vercel-protection-bypass'] === 'hunter2') seen.push(name);
        next(req, res);
      };
    const elsewhere = { '/shoes': spy('live', html()), '/away': spy('live away', html()) };
    sites = await startSites(elsewhere, {});
    const liveUrl = sites.liveUrl;
    const body = `<h1>Shoes</h1><a href="${liveUrl}/away">x</a><a href="/size">y</a>`;
    const preview = await startSites(
      {},
      {
        '/shoes': spy('preview', html({ body })),
        '/size': spy('preview link', html()),
        '/moved': spy('preview moved', redirect(`${liveUrl}/away`)),
      },
    );
    await checkPages({
      liveUrl,
      previewUrl: preview.previewUrl,
      pages: ['/shoes', '/moved'],
      allowLocal: true,
      failOnNewProblems: false,
      bypassSecret: 'hunter2',
    });
    await preview.close();
    expect(sites.live.hits.filter(({ path }) => path === '/away').length).toBeGreaterThan(1);
    expect(new Set(seen)).toEqual(new Set(['preview', 'preview link', 'preview moved']));
  });
});
