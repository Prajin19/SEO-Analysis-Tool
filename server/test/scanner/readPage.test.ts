import type { ServerResponse } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createSafeHttp, type SafeHttpClient } from '../../src/net/safeHttp.js';
import { readOtherPage, readOwnPage } from '../../src/scanner/readPage.js';
import { startTestServer, stubResolver, type TestServer } from '../net/testServer.js';

const TERM = 'running shoes';
const FILLER = 'These words are here so that the page has enough text to be read properly. '.repeat(
  3,
);

const PAGES: Record<string, string> = {
  '/full': `<title>Running shoes</title>
    <meta name="description" content="All about running shoes">
    <script type="application/ld+json">{"@context":"https://schema.org","@type":"Product"}</script>
    <h1>Our <em>running</em> shoes</h1><p>${FILLER}</p>`,
  '/bare': `<title>Welcome</title><h1>Hello</h1><p>${FILLER}</p>
    <script>const hidden = 'running shoes';</script><style>.running .shoes {}</style>
    <noscript>running shoes</noscript><template>running shoes</template>
    <svg><g><text>running shoes</text></g></svg>`,
  '/two-headings': `<h1> </h1><h1>Second one</h1><p>${FILLER}</p>`,
  '/glued': `<p>${FILLER}</p><ul><li>running</li><li>shoes</li></ul>`,
  '/graph': `<script type="application/ld+json">{"@graph":[{"@type":["Article","https://schema.org/FAQPage"]},{"@type":"Article"}]}</script>
    <script type="application/ld+json">[{"@type":"Person"}, null, 5]</script>
    <script type="application/ld+json">{ not json </script>
    <script type="application/ld+json">{"@type":"<b>bad</b>"}</script>
    <div itemscope itemtype="https://schema.org/Offer">x</div><p>${FILLER}</p>`,
  '/script-built':
    '<title>Running shoes</title><div id="root"></div><script src="app.js"></script>',
};

describe('reading a page for a comparison (local server, offline)', () => {
  let server: TestServer;
  let client: SafeHttpClient;
  let base: string;
  let robots = '';

  beforeAll(async () => {
    server = await startTestServer({
      '/robots.txt': (_req, res) => res.writeHead(200).end(robots),
      ...Object.fromEntries(
        Object.entries(PAGES).map(([path, html]) => [
          path,
          (_req: unknown, res: ServerResponse) =>
            res.writeHead(200, { 'Content-Type': 'text/html' }).end(html),
        ]),
      ),
      '/moved': (_req, res) => res.writeHead(301, { Location: '/full' }).end(),
      '/refused': (_req, res) =>
        res.writeHead(403, { 'Content-Type': 'text/html' }).end(PAGES['/full']),
      '/pdf': (_req, res) => res.writeHead(200, { 'Content-Type': 'application/pdf' }).end('%PDF'),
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
  beforeEach(() => {
    robots = '';
    server.hits.length = 0;
  });

  const paths = () => server.hits.map((hit) => hit.path);

  it('notes where the keyword is, the structured data and the number of words', async () => {
    const { facts, unreadable } = await readOwnPage(client, `${base}/full`, TERM);
    expect(unreadable).toBeNull();
    expect(facts).toMatchObject({
      keywordInTitle: true,
      keywordInHeading: true,
      keywordInDescription: true,
      keywordInText: true,
      structuredData: ['Product'],
    });
    expect(facts!.words).toBe(3 + FILLER.trim().split(' ').length);
  });

  it('keeps the title and first filled main heading of the user’s own page only', async () => {
    const own = await readOwnPage(client, `${base}/two-headings`, TERM);
    expect(own.texts).toEqual({ title: null, heading: 'Second one' });
    expect((await readOwnPage(client, `${base}/full`, TERM)).texts).toEqual({
      title: 'Running shoes',
      heading: 'Our running shoes',
    });
    expect(await readOtherPage(client, `${base}/full`, TERM)).not.toHaveProperty('texts');
  });

  it('doesn’t count code and other text that visitors never see', async () => {
    const { facts } = await readOwnPage(client, `${base}/bare`, TERM);
    expect(facts).toMatchObject({
      keywordInTitle: false,
      keywordInHeading: false,
      keywordInDescription: false,
      keywordInText: false,
      structuredData: [],
    });
  });

  it('keeps words of neighbouring elements apart', async () => {
    const { facts } = await readOwnPage(client, `${base}/glued`, TERM);
    expect(facts!.keywordInText).toBe(true);
  });

  it('reads the types of all structured data, once each, ignoring what isn’t a type', async () => {
    const { facts } = await readOwnPage(client, `${base}/graph`, TERM);
    expect(facts!.structuredData).toEqual(['Article', 'FAQPage', 'Person', 'Offer']);
  });

  it('makes one request for the page, and tests none of its links', async () => {
    await readOtherPage(client, `${base}/full`, TERM);
    expect(paths()).toEqual(['/robots.txt', '/full']);
  });

  it('doesn’t open another site’s page when its robots.txt says no', async () => {
    robots = 'User-agent: *\nDisallow: /full';
    expect(await readOtherPage(client, `${base}/full`, TERM)).toEqual({
      facts: null,
      unreadable: 'not-allowed',
    });
    expect(paths()).toEqual(['/robots.txt']);
  });

  it('drops a page that redirects to one robots.txt closes', async () => {
    robots = 'User-agent: *\nDisallow: /full';
    expect((await readOtherPage(client, `${base}/moved`, TERM)).unreadable).toBe('not-allowed');
  });

  it('doesn’t ask robots.txt about the user’s own page', async () => {
    robots = 'User-agent: *\nDisallow: /';
    expect((await readOwnPage(client, `${base}/full`, TERM)).facts).not.toBeNull();
    expect(paths()).toEqual(['/full']);
  });

  it.each([
    ['/refused', 'refused'],
    ['/pdf', 'not-a-page'],
    ['/script-built', 'no-text'],
  ])('%s → %s', async (path, reason) => {
    expect(await readOwnPage(client, base + path, TERM)).toEqual({
      facts: null,
      unreadable: reason,
      texts: null,
    });
  });

  it('never connects to a private address', async () => {
    const result = await readOwnPage(client, `http://evil.test:${server.port}/full`, TERM);
    expect(result).toEqual({ facts: null, unreadable: 'unreachable', texts: null });
    expect(server.hits).toEqual([]);
  });
});
