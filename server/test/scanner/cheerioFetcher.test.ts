import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSafeHttp, type SafeHttpClient } from '../../src/net/safeHttp.js';
import { analyzePage } from '../../src/scanner/analyzePage.js';
import { fetchPage, PAGE_FETCH_LIMITS } from '../../src/scanner/fetchers/cheerioFetcher.js';
import { startTestServer, stubResolver, type TestServer } from '../net/testServer.js';

const PAGE = `<!doctype html><html lang="en"><head><title>Local test page</title></head>
<body><h1>Hello</h1><a href="about">About</a></body></html>`;

describe('fetchPage (local server, offline)', () => {
  let server: TestServer;
  let client: SafeHttpClient;
  let base: string;

  beforeAll(async () => {
    server = await startTestServer({
      '/page': (_req, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end(PAGE),
      '/dir/start': (_req, res) => res.writeHead(301, { Location: '/docs/page' }).end(),
      '/docs/page': (_req, res) =>
        res.writeHead(200, { 'Content-Type': 'Text/HTML; Charset=UTF-8' }).end(PAGE),
      '/latin1': (_req, res) =>
        res
          .writeHead(200, { 'Content-Type': 'text/html; charset=windows-1252' })
          .end(Buffer.from([0x3c, 0x74, 0x69, 0x74, 0x6c, 0x65, 0x3e, 0x43, 0x61, 0x66, 0xe9])), // "<title>Café"
      '/bad-charset': (_req, res) =>
        res
          .writeHead(200, { 'Content-Type': 'text/html; charset=no-such-charset' })
          .end('<p>ok</p>'),
      '/bom': (_req, res) =>
        res
          .writeHead(200, { 'Content-Type': 'text/html' })
          .end(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('<p>bom</p>')])),
      '/missing': (_req, res) =>
        res.writeHead(404, { 'Content-Type': 'text/html' }).end('<title>Not found</title>'),
      '/json': (_req, res) => res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}'),
      '/image': (_req, res) => res.writeHead(200, { 'Content-Type': 'image/png' }).end('png'),
      '/plain': (_req, res) => res.writeHead(200, { 'Content-Type': 'text/plain' }).end('<p>x</p>'),
      '/no-type': (_req, res) => res.writeHead(200).end('<p>x</p>'),
      '/huge': (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('a'.repeat(PAGE_FETCH_LIMITS.maxBodyBytes + 1));
      },
    });
    base = `http://site.test:${server.port}`;
    client = createSafeHttp({
      isAllowedAddress: (ip) => ip === '127.0.0.1',
      allowedPorts: [server.port],
      resolveAll: stubResolver({ 'site.test': ['127.0.0.1'], 'evil.test': ['10.0.0.1'] }),
    });
  });

  afterAll(async () => {
    await client.close();
    await server.close();
  });

  it('returns the PageInput analyzePage() needs', async () => {
    const page = await fetchPage(client, `${base}/page`);
    expect(page.html).toBe(PAGE);
    expect(page.finalUrl).toBe(`${base}/page`);
    expect(page.fetchInfo).toMatchObject({
      status: 200,
      redirects: 0,
      htmlBytes: Buffer.byteLength(PAGE),
    });
    expect(page.fetchInfo.headers['content-type']).toBe('text/html');
    expect(page.fetchInfo.ttfbMs).toBeGreaterThanOrEqual(0);
    expect(page.fetchInfo.totalMs).toBeGreaterThanOrEqual(page.fetchInfo.ttfbMs);
  });

  it('sends an HTML Accept header', async () => {
    await fetchPage(client, `${base}/page`);
    expect(server.hits.at(-1)).toMatchObject({
      method: 'GET',
      path: '/page',
      accept: expect.stringContaining('text/html') as unknown,
    });
  });

  it('feeds analyzePage end to end, resolving links against the final URL after redirects', async () => {
    const page = await fetchPage(client, `${base}/dir/start`);
    expect(page.finalUrl).toBe(`${base}/docs/page`);
    expect(page.fetchInfo.redirects).toBe(1);

    const metrics = analyzePage(page);
    expect(metrics.url).toBe(`${base}/docs/page`);
    expect(metrics.title.text).toBe('Local test page');
    expect(metrics.fetchPerf).toMatchObject({ status: 200, redirects: 1 });
    expect(metrics.links.candidates).toEqual([`${base}/docs/about`]);
  });

  it('accepts the media type case-insensitively, with parameters', async () => {
    await expect(fetchPage(client, `${base}/docs/page`)).resolves.toMatchObject({ html: PAGE });
  });

  it('decodes the declared charset', async () => {
    expect((await fetchPage(client, `${base}/latin1`)).html).toBe('<title>Café');
  });

  it('falls back to UTF-8 for an unknown charset label', async () => {
    expect((await fetchPage(client, `${base}/bad-charset`)).html).toBe('<p>ok</p>');
  });

  it('strips a UTF-8 byte-order mark', async () => {
    expect((await fetchPage(client, `${base}/bom`)).html).toBe('<p>bom</p>');
  });

  it('returns non-2xx HTML pages with their status, leaving the decision to the caller', async () => {
    const page = await fetchPage(client, `${base}/missing`);
    expect(page.fetchInfo.status).toBe(404);
  });

  it.each([
    ['/json', 'application/json'],
    ['/image', 'image/png'],
    ['/plain', 'text/plain'],
    ['/no-type', null],
  ])('rejects %s (Content-Type %s) with NOT_HTML', async (path, contentType) => {
    await expect(fetchPage(client, `${base}${path}`)).rejects.toMatchObject({
      code: 'NOT_HTML',
      details: { contentType },
    });
  });

  it('reports the status with NOT_HTML: a plain-text 404 is still a missing page', async () => {
    await expect(fetchPage(client, `${base}/nowhere`)).rejects.toMatchObject({
      code: 'NOT_HTML',
      details: { status: 404 },
    });
  });

  it('enforces the 2 MB page limit (BODY_TOO_LARGE from safeHttp)', async () => {
    await expect(fetchPage(client, `${base}/huge`)).rejects.toMatchObject({
      code: 'BODY_TOO_LARGE',
    });
  });

  it('passes safeHttp SSRF errors through unchanged', async () => {
    await expect(fetchPage(client, `http://evil.test:${server.port}/`)).rejects.toMatchObject({
      code: 'BLOCKED_ADDRESS',
    });
  });
});
