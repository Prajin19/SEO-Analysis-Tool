import { Redis } from 'ioredis';
import { AppError } from '../lib/errors.js';
import { logErrorRedacted } from '../lib/redact.js';

/**
 * Redis connections for the job queue (BullMQ) and, later, the rank cache and locks.
 *
 * - `redis://` for local development and tests, `rediss://` (TLS) for production (Upstash).
 *   TLS is switched on explicitly for `rediss://` rather than relying on URL parsing.
 * - `maxRetriesPerRequest: null`: BullMQ requires this for its connections. A command then
 *   waits for a reconnect instead of failing after a fixed number of retries.
 * - Connections are created **lazily** and opened by `connectRedis()`, which pings and fails
 *   fast at startup instead of hanging or retrying forever.
 * - Errors are logged through the redacting logger. The connection URL contains the
 *   password and never appears in logs.
 *
 * ioredis is the client BullMQ 5 uses itself, pinned to the same version, so these
 * connection objects can be handed straight to BullMQ.
 */

export const REDIS_CONNECT_TIMEOUT_MS = 10_000;
export const REDIS_CLOSE_TIMEOUT_MS = 5_000;

export interface CreateRedisOptions {
  /** Where connection errors are reported (default: the redacting logger). */
  logError?: (message: string, err: unknown) => void;
  connectTimeoutMs?: number;
}

export function createRedis(url: string, options: CreateRedisOptions = {}): Redis {
  const { logError = logErrorRedacted, connectTimeoutMs = REDIS_CONNECT_TIMEOUT_MS } = options;
  const tls = new URL(url).protocol === 'rediss:' ? {} : undefined;

  const redis = new Redis(url, {
    lazyConnect: true,
    maxRetriesPerRequest: null,
    connectTimeout: connectTimeoutMs,
    ...(tls ? { tls } : {}),
  });
  // Without a listener, ioredis prints raw errors itself. Route them through redaction.
  redis.on('error', (err: unknown) => logError('Redis connection error', err));
  return redis;
}

/**
 * Opens the connection and checks it with PING. Rejects with REDIS_UNAVAILABLE on the first
 * connection error (e.g. connection refused, which ioredis would otherwise keep retrying in
 * the background) or if Redis doesn't answer within the timeout (e.g. it accepts the
 * connection but never replies). Then stops ioredis from retrying, so a failed startup
 * leaves nothing running.
 */
export async function connectRedis(
  redis: Redis,
  timeoutMs: number = REDIS_CONNECT_TIMEOUT_MS,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  let onError: ((err: unknown) => void) | undefined;
  const failure = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Redis did not respond within ${timeoutMs} ms`)),
      timeoutMs,
    );
    onError = reject;
    redis.once('error', onError);
  });
  try {
    await Promise.race([
      (async () => {
        await redis.connect();
        await redis.ping();
      })(),
      failure,
    ]);
  } catch (err) {
    redis.disconnect(); // stop reconnect attempts
    throw new AppError('REDIS_UNAVAILABLE', 'Could not connect to Redis', undefined, {
      cause: err,
    });
  } finally {
    clearTimeout(timer);
    if (onError) redis.off('error', onError);
  }
}

/**
 * Closes a connection and waits until it has really ended (ioredis status `end`): QUIT,
 * which lets pending replies arrive, or a hard disconnect if QUIT fails, doesn't finish
 * in time, or the connection never opened. Never throws, and never waits longer than
 * `timeoutMs` in total.
 *
 * QUIT resolves when Redis *replies*, but the socket closes a moment later, so the 'end'
 * event (not QUIT's reply) is what tells us the connection is gone.
 */
export async function closeRedis(
  redis: Redis,
  timeoutMs: number = REDIS_CLOSE_TIMEOUT_MS,
): Promise<void> {
  if (redis.status === 'end') return;
  const ended = new Promise<void>((resolve) => redis.once('end', () => resolve()));
  const deadline = Date.now() + timeoutMs;

  /** True if `promise` settles successfully before the overall deadline. */
  async function beforeDeadline(promise: Promise<unknown>): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now()));
    });
    try {
      return await Promise.race([promise.then(() => true), timeout]);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  if (redis.status === 'ready' && (await beforeDeadline(redis.quit().then(() => ended)))) {
    return;
  }
  // Read the status again: it may have changed while QUIT was in progress.
  if (currentStatus(redis) !== 'end') {
    redis.disconnect();
    await beforeDeadline(ended);
  }
}

/** The live connection status (a function, so TypeScript doesn't keep an earlier narrowed value). */
function currentStatus(redis: Redis): string {
  return redis.status;
}
