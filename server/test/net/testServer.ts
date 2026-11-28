import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ResolveAll } from '../../src/net/safeHttp.js';

export type Handler = (req: IncomingMessage, res: ServerResponse) => void;

export interface TestServer {
  port: number;
  /** Requests received, in order (method, path, Host and Accept headers). */
  hits: { method: string; path: string; host: string; accept: string }[];
  close(): Promise<void>;
}

/** A local HTTP server on 127.0.0.1 with one handler per path. Offline: nothing leaves the machine. */
export async function startTestServer(routes: Record<string, Handler>): Promise<TestServer> {
  const hits: TestServer['hits'] = [];
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    hits.push({
      method: req.method ?? '',
      path,
      host: req.headers.host ?? '',
      accept: req.headers.accept ?? '',
    });
    const handler = routes[path];
    if (handler) handler(req, res);
    else res.writeHead(404).end('not found');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    port,
    hits,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections(); // also ends deliberately stalled responses
        server.close(() => resolve());
      }),
  };
}

/** A stub DNS resolver: hostname → addresses. Unknown names fail like real DNS (ENOTFOUND). */
export function stubResolver(table: Record<string, string[]>): ResolveAll {
  return (hostname, callback) => {
    const addresses = table[hostname];
    if (!addresses) {
      callback(
        Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }),
        [],
      );
      return;
    }
    callback(
      null,
      addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
    );
  };
}
