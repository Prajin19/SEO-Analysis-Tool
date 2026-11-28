import { ScanResultSchema } from '@seo/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSafeHttp, type SafeHttpClient } from '../../src/net/safeHttp.js';
import { runScan } from '../../src/scanner/runScan.js';
import { startTestServer, stubResolver, type TestServer } from '../net/testServer.js';

describe('runScan (local server, offline)', () => {
  let server: TestServer;
  let client: SafeHttpClient;
  let base: string;

  beforeAll(async () => {
    server = await startTestServer({
      '/start': (_req, res) => res.writeHead(301, { Location: '/site/home' }).end(),
      '/site/home': (_req, res) =>
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
          `<!doctype html><html lang="en"><head><title>Home page</title></head><body>
             <h1>Welcome</h1>
             <a href="about">About</a>
             <a href="old">Old page</a>
             <a href="gone">Gone</a>
             <a href="http://evil.test:${server.port}/">Internal trap</a>
             <a href="http://169.254.169.254/">Metadata trap</a>
           </body></html>`,
        ),
      '/site/about': (_req, res) => res.writeHead(200).end(),
      '/site/old': (_req, res) => res.writeHead(301, { Location: '/site/about' }).end(),
      '/site/gone': (_req, res) => res.writeHead(410).end(),
      '/json': (_req, res) => res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}'),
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

  it('runs fetch → analyze → link check and returns a schema-valid ScanResult', async () => {
    const result = await runScan(client, `${base}/start`);
    expect(ScanResultSchema.safeParse(result).success).toBe(true);

    // Fetch + analysis, using the final URL after the redirect
    expect(result.url).toBe(`${base}/site/home`);
    expect(result.title.text).toBe('Home page');
    expect(result.fetchPerf).toMatchObject({ status: 200, redirects: 1 });

    // Link checks, with relative links resolved against the final URL
    expect(result.linkChecks).toEqual({
      checked: 5,
      ok: 1,
      broken: [{ url: `${base}/site/gone`, status: 410 }],
      redirected: [{ url: `${base}/site/old`, finalUrl: `${base}/site/about`, status: 200 }],
      unverified: [
        { url: `http://evil.test:${server.port}/`, reason: 'BLOCKED', status: null },
        { url: 'http://169.254.169.254/', reason: 'BLOCKED', status: null },
      ],
    });
  });

  it('never sends a request to a blocked link target', async () => {
    await runScan(client, `${base}/site/home`);
    expect(server.hits.some((h) => h.host.startsWith('evil.test'))).toBe(false);
  });

  it('fails the scan with NOT_HTML and checks no links', async () => {
    const before = server.hits.length;
    await expect(runScan(client, `${base}/json`)).rejects.toMatchObject({ code: 'NOT_HTML' });
    expect(server.hits.length - before).toBe(1); // only the page request itself
  });

  it('fails the scan for a blocked start URL without sending any request', async () => {
    const before = server.hits.length;
    await expect(runScan(client, `http://evil.test:${server.port}/`)).rejects.toMatchObject({
      code: 'BLOCKED_ADDRESS',
    });
    expect(server.hits.length).toBe(before);
  });
});
