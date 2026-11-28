import { LinkCheckResultsSchema } from '@seo/shared';
import type { ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSafeHttp, type SafeHttpClient } from '../../src/net/safeHttp.js';
import { CONCURRENCY, checkLinks } from '../../src/scanner/linkChecker.js';
import { startTestServer, stubResolver, type TestServer } from '../net/testServer.js';

const FAST = { timeoutMs: 300, maxRedirects: 5 };

describe('checkLinks (local server, offline)', () => {
  let server: TestServer;
  let client: SafeHttpClient;
  let base: string;
  let inFlight = 0;
  let maxInFlight = 0;
  const status = (code: number) => (_req: unknown, res: ServerResponse) =>
    res.writeHead(code).end();

  beforeAll(async () => {
    server = await startTestServer({
      '/ok': status(200),
      '/missing': status(404),
      '/gone': status(410),
      '/auth': status(401),
      '/forbidden': status(403),
      '/limited': status(429),
      '/error': status(500),
      '/unavailable': status(503),
      '/bad-request': status(400),
      // HEAD not supported: 405/501 on HEAD, real answer on GET
      '/head-405': (req, res) => res.writeHead(req.method === 'HEAD' ? 405 : 200).end(),
      '/head-501-missing': (req, res) => res.writeHead(req.method === 'HEAD' ? 501 : 404).end(),
      '/head-405-huge': (req, res) => {
        if (req.method === 'HEAD') return void res.writeHead(405).end();
        res.writeHead(200).end('x'.repeat(100_000)); // ignores Range and sends a big body
      },
      '/moved': (_req, res) => res.writeHead(301, { Location: '/ok' }).end(),
      '/moved-missing': (_req, res) => res.writeHead(301, { Location: '/missing' }).end(),
      '/to-metadata': (_req, res) =>
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' }).end(),
      '/loop': (_req, res) => res.writeHead(302, { Location: '/loop' }).end(),
      '/slow': (_req, res) => {
        setTimeout(() => res.writeHead(200).end(), 1000);
      },
      '/counted': (_req, res) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        setTimeout(() => {
          inFlight--;
          res.writeHead(200).end();
        }, 60);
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

  const one = async (path: string) => checkLinks(client, [`${base}${path}`], FAST);

  it('counts a 2xx link as ok', async () => {
    expect(await one('/ok')).toEqual({
      checked: 1,
      ok: 1,
      broken: [],
      redirected: [],
      unverified: [],
    });
  });

  it.each([
    ['/missing', 404],
    ['/gone', 410],
  ])('reports %s as a confirmed broken link (%i)', async (path, code) => {
    expect((await one(path)).broken).toEqual([{ url: `${base}${path}`, status: code }]);
  });

  it.each([
    ['/auth', 401],
    ['/forbidden', 403],
    ['/limited', 429],
    ['/error', 500],
    ['/unavailable', 503],
    ['/bad-request', 400],
  ])('treats %s (%i) as unverified, not broken', async (path, code) => {
    const result = await one(path);
    expect(result.broken).toEqual([]);
    expect(result.unverified).toEqual([
      { url: `${base}${path}`, reason: 'HTTP_STATUS', status: code },
    ]);
  });

  it('falls back from HEAD 405 to a ranged GET', async () => {
    const before = server.hits.length;
    expect((await one('/head-405')).ok).toBe(1);
    expect(server.hits.slice(before).map((h) => h.method)).toEqual(['HEAD', 'GET']);
  });

  it('falls back from HEAD 501 and classifies the GET answer (404 = broken)', async () => {
    expect((await one('/head-501-missing')).broken).toEqual([
      { url: `${base}/head-501-missing`, status: 404 },
    ]);
  });

  it('does not misreport a working link when the GET fallback ignores Range and sends a big body', async () => {
    expect(await one('/head-405-huge')).toMatchObject({ ok: 1, unverified: [] });
  });

  it('does not fall back to GET for other statuses', async () => {
    const before = server.hits.length;
    await one('/missing');
    expect(server.hits.slice(before).map((h) => h.method)).toEqual(['HEAD']);
  });

  it('reports a link that works after redirects as redirected, with its final URL', async () => {
    expect((await one('/moved')).redirected).toEqual([
      { url: `${base}/moved`, finalUrl: `${base}/ok`, status: 200 },
    ]);
  });

  it('reports a redirect that ends at 404 as broken', async () => {
    expect((await one('/moved-missing')).broken).toEqual([
      { url: `${base}/moved-missing`, status: 404 },
    ]);
  });

  describe('SSRF protection for link targets', () => {
    it.each([
      ['http://169.254.169.254/latest/meta-data/', 'metadata IP literal'],
      ['http://127.0.0.2/', 'loopback address outside the test policy'],
      ['http://10.1.2.3/', 'private IP literal'],
    ])('never requests %s (%s) and reports it as BLOCKED', async (url) => {
      const before = server.hits.length;
      expect((await checkLinks(client, [url], FAST)).unverified).toEqual([
        { url, reason: 'BLOCKED', status: null },
      ]);
      expect(server.hits.length).toBe(before);
    });

    it('blocks a hostname that resolves to a private IP', async () => {
      const url = `http://evil.test:${server.port}/`;
      expect((await checkLinks(client, [url], FAST)).unverified).toEqual([
        { url, reason: 'BLOCKED', status: null },
      ]);
    });

    it('blocks a link that redirects to an internal address', async () => {
      expect((await one('/to-metadata')).unverified).toEqual([
        { url: `${base}/to-metadata`, reason: 'BLOCKED', status: null },
      ]);
    });
  });

  it.each([
    ['/slow', 'TIMEOUT'],
    ['/loop', 'TOO_MANY_REDIRECTS'],
  ])('reports %s as unverified with reason %s', async (path, reason) => {
    expect((await one(path)).unverified).toEqual([{ url: `${base}${path}`, reason, status: null }]);
  });

  it('reports DNS failures as unverified NETWORK_ERROR', async () => {
    const url = `http://unknown.test:${server.port}/`;
    expect((await checkLinks(client, [url], FAST)).unverified).toEqual([
      { url, reason: 'NETWORK_ERROR', status: null },
    ]);
  });

  it(`checks at most ${CONCURRENCY} links at the same time`, async () => {
    maxInFlight = 0;
    const urls = Array.from({ length: 12 }, (_, i) => `${base}/counted?i=${i}`);
    const result = await checkLinks(client, urls, FAST);
    expect(result).toMatchObject({ checked: 12, ok: 12 });
    expect(maxInFlight).toBe(CONCURRENCY);
  });

  it('keeps input order and puts every link in exactly one category', async () => {
    const paths = ['/gone', '/ok', '/auth', '/moved', '/missing', '/error'];
    const result = await checkLinks(
      client,
      paths.map((p) => `${base}${p}`),
      FAST,
    );
    expect(result.checked).toBe(6);
    expect(result.ok).toBe(1);
    expect(result.broken.map((b) => b.url)).toEqual([`${base}/gone`, `${base}/missing`]);
    expect(result.unverified.map((u) => u.url)).toEqual([`${base}/auth`, `${base}/error`]);
    expect(result.redirected.map((r) => r.url)).toEqual([`${base}/moved`]);
    expect(LinkCheckResultsSchema.safeParse(result).success).toBe(true);
  });

  it('checks no more than the candidate cap and makes no requests for an empty list', async () => {
    const before = server.hits.length;
    expect(await checkLinks(client, [], FAST)).toEqual({
      checked: 0,
      ok: 0,
      broken: [],
      redirected: [],
      unverified: [],
    });
    expect(server.hits.length).toBe(before);

    const many = Array.from({ length: 30 }, (_, i) => `${base}/ok?i=${i}`);
    expect((await checkLinks(client, many, FAST)).checked).toBe(25);
  });
});
