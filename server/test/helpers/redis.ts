import { createServer, connect as connectTcp, type AddressInfo, type Socket } from 'node:net';

/**
 * Redis for tests. Tests that need a real Redis run only when TEST_REDIS_URL is set, e.g.
 *   docker run --rm -p 6379:6379 redis:7     and     TEST_REDIS_URL=redis://127.0.0.1:6379
 *
 * Tests must NEVER use Upstash or any shared Redis: they would consume its command quota and
 * could touch real data. `assertLocalRedisUrl` therefore accepts only a plain redis:// URL on
 * a loopback address, and refuses rediss:// (TLS, as Upstash uses) and any other host.
 */
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

export function assertLocalRedisUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('TEST_REDIS_URL is not a valid URL');
  }
  const host = parsed.hostname.replace(/^\[(.*)\]$/, '$1');
  if (parsed.protocol !== 'redis:' || !['127.0.0.1', 'localhost', '::1'].includes(host)) {
    throw new Error('Refusing to run tests against a non-local Redis (TEST_REDIS_URL)');
  }
}

export interface RedisProxy {
  /** A redis:// URL that points at the proxy. */
  url: string;
  /** Connections the proxy has accepted so far (forwarded or refused). */
  accepted(): number;
  /** Bytes clients have sent through forwarded connections. */
  bytesForwarded(): number;
  /** Connections from the proxy to the real Redis that are still open. */
  openToRedis(): number;
  /** All sockets still open on either side of the proxy. */
  openSockets(): number;
  close(): Promise<void>;
}

/**
 * A local TCP proxy in front of the test Redis, so a test can watch exactly its own
 * connections. (A global count such as CLIENT LIST also sees other test files' connections,
 * which run in parallel.) The first `forwardLimit` connections are forwarded to Redis; later
 * ones are refused the way Redis itself refuses clients over its maxclients limit: an error
 * reply, then the socket is closed.
 */
export async function startRedisProxy(
  targetUrl: string,
  { forwardLimit = Infinity }: { forwardLimit?: number } = {},
): Promise<RedisProxy> {
  assertLocalRedisUrl(targetUrl);
  const target = new URL(targetUrl);
  let accepted = 0;
  let bytes = 0;
  const open = new Set<Socket>();
  const toRedis = new Set<Socket>();
  const track = (socket: Socket, set = open) => {
    set.add(socket);
    socket.on('close', () => set.delete(socket));
  };

  const server = createServer((client) => {
    track(client);
    if (++accepted > forwardLimit) {
      // Discard what the client sends, so this socket sees the client close it (a paused
      // socket never emits 'end').
      client.resume();
      client.end('-ERR max number of clients reached\r\n');
      return;
    }
    const upstream = connectTcp(Number(target.port || 6379), target.hostname);
    track(upstream);
    track(upstream, toRedis);
    client.on('data', (chunk: Buffer) => (bytes += chunk.length));
    client.pipe(upstream).pipe(client);
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
    client.on('error', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `redis://127.0.0.1:${port}`,
    accepted: () => accepted,
    bytesForwarded: () => bytes,
    openToRedis: () => toRedis.size,
    openSockets: () => open.size,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of open) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
