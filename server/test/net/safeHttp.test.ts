import type { LookupAddress } from 'node:dns';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/lib/errors.js';
import {
  createGuardedLookup,
  createSafeHttp,
  type SafeHttpClient,
} from '../../src/net/safeHttp.js';
import { startTestServer, stubResolver, type TestServer } from './testServer.js';

const LIMITS = { timeoutMs: 2000, maxBodyBytes: 1024 };

/** Hostnames used by the tests. Everything resolves via the stub, never via real DNS. */
const DNS = {
  'site.test': ['127.0.0.1'], // our local test server
  'evil.test': ['10.0.0.1'], // private
  'mixed.test': ['8.8.8.8', '10.0.0.5'], // one public, one private
  'metadata.test': ['169.254.169.254'],
  localhost: ['127.0.0.1'],
};

describe('safeHttp: URL and address policy (strict defaults, no network)', () => {
  const client = createSafeHttp({ resolveAll: stubResolver(DNS) });
  afterAll(() => client.close());

  it.each([
    ['ftp://example.com/file', 'non-http scheme'],
    ['file:///etc/passwd', 'file scheme'],
    ['not a url', 'unparseable'],
    ['http://user:pass@example.com/', 'embedded credentials'],
    ['http://example.com:8080/', 'non-standard port'],
    ['https://example.com:22/', 'SSH port'],
  ])('rejects %s (%s) with BLOCKED_URL', async (url) => {
    await expect(client.request(url, LIMITS)).rejects.toMatchObject({ code: 'BLOCKED_URL' });
  });

  it.each([
    ['http://127.0.0.1/', 'IPv4 loopback literal'],
    ['http://[::1]/', 'IPv6 loopback literal'],
    ['http://169.254.169.254/latest/meta-data/', 'cloud metadata literal'],
    ['http://10.1.2.3/', 'private literal'],
    ['http://2130706433/', 'decimal spelling of 127.0.0.1'],
    ['http://0x7f.1/', 'hex/short spelling of 127.0.0.1'],
    ['http://[::ffff:127.0.0.1]/', 'IPv4-mapped IPv6 loopback'],
    ['http://localhost/', 'hostname resolving to loopback'],
    ['http://evil.test/', 'hostname resolving to a private IP'],
    ['http://metadata.test/', 'hostname resolving to the metadata IP'],
    ['http://mixed.test/', 'hostname with one public and one private address'],
  ])('rejects %s (%s) with BLOCKED_ADDRESS', async (url) => {
    await expect(client.request(url, LIMITS)).rejects.toMatchObject({ code: 'BLOCKED_ADDRESS' });
  });

  it('never puts the resolved private IP in the error', async () => {
    const error = await client.request('http://evil.test/', LIMITS).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect(
      JSON.stringify({ ...(error as AppError), message: (error as Error).message }),
    ).not.toContain('10.0.0.1');
  });
});

describe('createGuardedLookup', () => {
  const allowPublic = (ip: string) => ip === '8.8.8.8' || ip === '2001:4860:4860::8888';
  const resolve = stubResolver({
    'dual.test': ['8.8.8.8', '2001:4860:4860::8888'],
    'mixed.test': ['8.8.8.8', '10.0.0.5'],
  });
  const lookup = createGuardedLookup(resolve, allowPublic);

  const run = (host: string, options: { all?: boolean; family?: number }) =>
    new Promise<{ err: unknown; address: unknown; family: unknown }>((done) => {
      lookup(host, options as never, (err, address, family) => done({ err, address, family }));
    });

  it('returns all checked addresses when Node asks for all (Happy Eyeballs)', async () => {
    const { err, address } = await run('dual.test', { all: true });
    expect(err).toBeNull();
    expect((address as LookupAddress[]).map((a) => a.address)).toEqual([
      '8.8.8.8',
      '2001:4860:4860::8888',
    ]);
  });

  it('returns a single checked address in the classic callback form', async () => {
    expect(await run('dual.test', {})).toEqual({ err: null, address: '8.8.8.8', family: 4 });
  });

  it('honours a requested address family', async () => {
    expect(await run('dual.test', { family: 6 })).toMatchObject({
      address: '2001:4860:4860::8888',
      family: 6,
    });
  });

  it('rejects the whole answer if any address is not allowed', async () => {
    const { err } = await run('mixed.test', { all: true });
    expect(err).toMatchObject({ code: 'BLOCKED_ADDRESS' });
  });

  it('passes DNS errors through', async () => {
    const { err } = await run('unknown.test', {});
    expect(err).toMatchObject({ code: 'ENOTFOUND' });
  });
});

describe('safeHttp: headers chosen by address', () => {
  it('chooses them anew after every redirect', async () => {
    const secrets: Record<string, unknown> = {};
    const other = await startTestServer({
      '/end': (req, res) => {
        secrets.other = req.headers['x-secret'];
        res.writeHead(200).end();
      },
    });
    const site = await startTestServer({
      '/start': (req, res) => {
        secrets.site = req.headers['x-secret'];
        res.writeHead(302, { Location: `http://127.0.0.1:${other.port}/end` }).end();
      },
    });
    const origin = `http://127.0.0.1:${site.port}`;
    const client = createSafeHttp({
      isAllowedAddress: (ip) => ip === '127.0.0.1',
      allowedPorts: [site.port, other.port],
      headersFor: (url) => (url.origin === origin ? { 'x-secret': 'hunter2' } : undefined),
    });
    await client.request(`${origin}/start`, LIMITS);
    expect(secrets).toEqual({ site: 'hunter2', other: undefined });
    await Promise.all([client.close(), site.close(), other.close()]);
  });
});

describe('safeHttp against a local server (test policy allows only 127.0.0.1 and its port)', () => {
  let server: TestServer;
  let client: SafeHttpClient;
  let base: string;

  beforeAll(async () => {
    server = await startTestServer({
      '/ok': (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html', 'X-Custom': 'yes' }).end('<p>hi</p>');
      },
      '/r1': (_req, res) => res.writeHead(301, { Location: '/r2' }).end(),
      '/r2': (_req, res) =>
        res.writeHead(302, { Location: `http://site.test:${server.port}/ok` }).end(),
      '/loop': (_req, res) => res.writeHead(302, { Location: '/loop' }).end(),
      '/to-metadata': (_req, res) =>
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' }).end(),
      '/to-evil': (_req, res) =>
        res.writeHead(307, { Location: `http://evil.test:${server.port}/` }).end(),
      '/to-ftp': (_req, res) => res.writeHead(308, { Location: 'ftp://site.test/' }).end(),
      '/to-port': (_req, res) => res.writeHead(302, { Location: 'http://site.test:6379/' }).end(),
      '/no-location': (_req, res) => res.writeHead(302).end(),
      '/slow-headers': (_req, res) => {
        setTimeout(() => res.writeHead(200).end('late'), 1000);
      },
      '/slow-body': (_req, res) => {
        res.writeHead(200);
        res.write('partial'); // then never ends
      },
      '/big-declared': (_req, res) =>
        res.writeHead(200, { 'Content-Length': '5000' }).end('x'.repeat(5000)),
      '/big-chunked': (_req, res) => {
        res.writeHead(200); // no Content-Length: streamed with chunked encoding
        for (let i = 0; i < 10; i++) res.write('y'.repeat(500));
        res.end();
      },
      '/exact': (_req, res) => res.writeHead(200).end('z'.repeat(1024)),
    });
    base = `http://site.test:${server.port}`;
    client = createSafeHttp({
      isAllowedAddress: (ip) => ip === '127.0.0.1',
      allowedPorts: [server.port],
      resolveAll: stubResolver(DNS),
    });
  });

  afterAll(async () => {
    await client.close();
    await server.close();
  });

  it('fetches a page and reports status, lowercase headers, body and timings', async () => {
    const res = await client.request(`${base}/ok`, LIMITS);
    expect(res).toMatchObject({ url: `${base}/ok`, status: 200, redirects: 0 });
    expect(res.headers['x-custom']).toBe('yes');
    expect(res.headers['content-type']).toBe('text/html');
    expect(res.body.toString()).toBe('<p>hi</p>');
    expect(res.ttfbMs).toBeGreaterThanOrEqual(0);
    expect(res.totalMs).toBeGreaterThanOrEqual(res.ttfbMs);
  });

  it('connects through the guarded lookup (the hostname exists only in the stub resolver)', async () => {
    await client.request(`${base}/ok`, LIMITS);
    expect(server.hits.at(-1)).toMatchObject({ path: '/ok', host: `site.test:${server.port}` });
  });

  it('sends HEAD requests and returns an empty body', async () => {
    const res = await client.request(`${base}/ok`, { ...LIMITS, method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(res.body.length).toBe(0);
    expect(server.hits.at(-1)?.method).toBe('HEAD');
  });

  it('follows and counts redirects, resolving relative and absolute Locations', async () => {
    const res = await client.request(`${base}/r1`, LIMITS);
    expect(res).toMatchObject({ url: `${base}/ok`, status: 200, redirects: 2 });
  });

  it('returns a 3xx without Location as the final response', async () => {
    expect((await client.request(`${base}/no-location`, LIMITS)).status).toBe(302);
  });

  it.each([
    ['/to-metadata', 'a metadata IP literal'],
    ['/to-evil', 'a hostname that resolves to a private IP'],
    ['/to-ftp', 'a non-http scheme'],
    ['/to-port', 'a disallowed port (Redis)'],
  ])('blocks a redirect from %s to %s with BLOCKED_REDIRECT', async (path) => {
    await expect(client.request(`${base}${path}`, LIMITS)).rejects.toMatchObject({
      code: 'BLOCKED_REDIRECT',
    });
  });

  it('stops after maxRedirects with TOO_MANY_REDIRECTS', async () => {
    const before = server.hits.length;
    await expect(
      client.request(`${base}/loop`, { ...LIMITS, maxRedirects: 5 }),
    ).rejects.toMatchObject({ code: 'TOO_MANY_REDIRECTS' });
    expect(server.hits.length - before).toBe(6); // the original request + 5 followed redirects
  });

  it('times out while waiting for headers', async () => {
    await expect(
      client.request(`${base}/slow-headers`, { ...LIMITS, timeoutMs: 150 }),
    ).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('times out while reading a stalled body', async () => {
    await expect(
      client.request(`${base}/slow-body`, { ...LIMITS, timeoutMs: 150 }),
    ).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('rejects a declared Content-Length over the limit without reading it', async () => {
    await expect(client.request(`${base}/big-declared`, LIMITS)).rejects.toMatchObject({
      code: 'BODY_TOO_LARGE',
    });
  });

  it('aborts a streamed body as soon as it exceeds the limit', async () => {
    await expect(client.request(`${base}/big-chunked`, LIMITS)).rejects.toMatchObject({
      code: 'BODY_TOO_LARGE',
    });
  });

  it('accepts a body exactly at the limit', async () => {
    expect((await client.request(`${base}/exact`, LIMITS)).body.length).toBe(1024);
  });

  it('discardBody returns the status without reading the body, even when it is over the limit', async () => {
    const res = await client.request(`${base}/big-chunked`, { ...LIMITS, discardBody: true });
    expect(res.status).toBe(200);
    expect(res.body.length).toBe(0);
  });

  it('reports DNS failures as NETWORK_ERROR with the cause code', async () => {
    await expect(
      client.request(`http://unknown.test:${server.port}/`, LIMITS),
    ).rejects.toMatchObject({ code: 'NETWORK_ERROR', details: { cause: 'ENOTFOUND' } });
  });
});

describe('safeHttp: connection failures', () => {
  it('reports a refused connection as NETWORK_ERROR', async () => {
    const closed = await startTestServer({});
    const port = closed.port;
    await closed.close(); // nothing listens on this port any more
    const client = createSafeHttp({
      isAllowedAddress: (ip) => ip === '127.0.0.1',
      allowedPorts: [port],
      resolveAll: stubResolver(DNS),
    });
    await expect(client.request(`http://site.test:${port}/`, LIMITS)).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
    });
    await client.close();
  });
});
