import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createServer, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeRedis, connectRedis, createRedis } from '../../src/queue/redis.js';
import { assertLocalRedisUrl, TEST_REDIS_URL } from '../helpers/redis.js';

describe('createRedis (no Redis needed)', () => {
  it('creates the client lazily: nothing connects until connectRedis()', async () => {
    const redis = createRedis('redis://127.0.0.1:6399', { logError: vi.fn() });
    expect(redis.status).toBe('wait');
    await closeRedis(redis);
  });

  it('uses the settings BullMQ requires', async () => {
    const redis = createRedis('redis://127.0.0.1:6399', { logError: vi.fn() });
    expect(redis.options.maxRetriesPerRequest).toBeNull();
    expect(redis.options.lazyConnect).toBe(true);
    await closeRedis(redis);
  });

  it('turns TLS on for rediss:// and off for redis://', async () => {
    const tlsClient = createRedis('rediss://default:pw@example.invalid:6379', {
      logError: vi.fn(),
    });
    const plainClient = createRedis('redis://127.0.0.1:6399', { logError: vi.fn() });
    expect(tlsClient.options.tls).toEqual({});
    expect(plainClient.options.tls).toBeUndefined();
    await closeRedis(tlsClient);
    await closeRedis(plainClient);
  });
});

describe('connectRedis / closeRedis failures (no Redis needed)', () => {
  /**
   * A local TCP server that counts connection attempts. `mode` decides what it does with them:
   * 'drop' closes each one at once (a broken Redis), 'silent' keeps it open without ever
   * answering (a hung Redis).
   */
  async function countingServer(mode: 'drop' | 'silent') {
    let connections = 0;
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      connections++;
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      if (mode === 'drop') socket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return {
      port,
      connections: () => connections,
      close: () =>
        new Promise<void>((resolve) => {
          for (const socket of sockets) socket.destroy();
          server.close(() => resolve());
        }),
    };
  }
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it('fails fast with REDIS_UNAVAILABLE when nothing listens, without leaking the password', async () => {
    const redis = createRedis('redis://user:sup3r-secret@127.0.0.1:1', { logError: vi.fn() });
    const started = Date.now();
    // The default timeout is 10 s, but a refused connection fails on its first error.
    const err = await connectRedis(redis).catch((e: unknown) => e);

    expect(err).toMatchObject({ code: 'REDIS_UNAVAILABLE', message: 'Could not connect to Redis' });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(JSON.stringify(err)).not.toContain('sup3r-secret');
  });

  it.each(['drop', 'silent'] as const)(
    'after a failed connect (%s server), ioredis makes no further connection attempts',
    async (mode) => {
      const server = await countingServer(mode);
      const redis = createRedis(`redis://127.0.0.1:${server.port}`, { logError: vi.fn() });

      await expect(connectRedis(redis, 300)).rejects.toMatchObject({ code: 'REDIS_UNAVAILABLE' });
      const attemptsAtFailure = server.connections();
      expect(attemptsAtFailure).toBeGreaterThanOrEqual(1);

      // ioredis would normally keep reconnecting every few hundred ms. After the failed
      // startup it must have stopped completely.
      await pause(1_500);
      expect(server.connections()).toBe(attemptsAtFailure);
      await server.close();
    },
  );

  it('closeRedis on a connection that never opened is safe and leaves it ended', async () => {
    const redis = createRedis('redis://127.0.0.1:6399', { logError: vi.fn() });
    await closeRedis(redis);
    expect(redis.status).toBe('end');
    await closeRedis(redis); // closing twice is harmless
  });
});

describe('assertLocalRedisUrl (keeps tests off Upstash and shared Redis)', () => {
  it.each([
    'rediss://default:token@eu1-example.upstash.io:6379',
    'redis://default:token@eu1-example.upstash.io:6379',
    'redis://10.0.0.5:6379',
    'rediss://127.0.0.1:6379',
    'not a url',
  ])('refuses %s', (url) => {
    expect(() => assertLocalRedisUrl(url)).toThrow();
  });

  it.each(['redis://127.0.0.1:6379', 'redis://localhost:6379/1', 'redis://[::1]:6379'])(
    'accepts %s',
    (url) => {
      expect(() => assertLocalRedisUrl(url)).not.toThrow();
    },
  );
});

describe.skipIf(!TEST_REDIS_URL)('against a real local Redis (TEST_REDIS_URL)', () => {
  const url = TEST_REDIS_URL as string;
  const prefix = `seo-test:${randomUUID()}:`;
  let redis: ReturnType<typeof createRedis>;

  beforeAll(async () => {
    assertLocalRedisUrl(url);
    redis = createRedis(url);
    await connectRedis(redis);
  });

  afterAll(async () => {
    const keys = await redis.keys(`${prefix}*`);
    if (keys.length > 0) await redis.del(...keys);
    await closeRedis(redis);
  });

  it('connects, pings and runs commands', async () => {
    expect(redis.status).toBe('ready');
    expect(await redis.ping()).toBe('PONG');
    await redis.set(`${prefix}k`, 'v', 'EX', 60);
    expect(await redis.get(`${prefix}k`)).toBe('v');
  });

  it('closes cleanly with QUIT', async () => {
    const second = createRedis(url);
    await connectRedis(second);
    await closeRedis(second);
    expect(second.status).toBe('end');
  });
});
