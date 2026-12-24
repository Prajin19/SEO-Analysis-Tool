import {
  startTestServer,
  type Handler,
  type TestServer,
} from '../../server/test/net/testServer.js';

/** A faultless page. `head` and `body` replace parts of it. */
export function html({
  title = 'Running shoes for every distance and season',
  body = '<h1>Running shoes</h1>',
  head = '',
} = {}): Handler {
  const description = 'Compare running shoes by distance, weight and price. '.repeat(2);
  return (_req, res) =>
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
      `<!doctype html><html lang="en"><head><title>${title}</title>
       <meta name="description" content="${description}">
       <meta name="viewport" content="width=device-width">
       <link rel="canonical" href="/shoes">${head}</head><body>${body}</body></html>`,
    );
}

export interface Sites {
  live: TestServer;
  preview: TestServer;
  liveUrl: string;
  previewUrl: string;
  close(): Promise<void>;
}

/** Two sites on this machine. Paths without a handler answer 404 in plain text. */
export async function startSites(
  live: Record<string, Handler>,
  preview: Record<string, Handler>,
): Promise<Sites> {
  const [a, b] = await Promise.all([startTestServer(live), startTestServer(preview)]);
  return {
    live: a,
    preview: b,
    liveUrl: `http://127.0.0.1:${a.port}`,
    previewUrl: `http://127.0.0.1:${b.port}`,
    close: async () => {
      await Promise.all([a.close(), b.close()]);
    },
  };
}
