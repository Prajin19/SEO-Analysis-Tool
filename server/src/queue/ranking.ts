import type { Queue, Worker, WorkerOptions } from 'bullmq';
import type { Redis } from 'ioredis';
import type { ObjectId } from 'mongodb';
import type { MongoConnection } from '../db/mongo.js';
import { createKeywordRepository } from '../models/keywordRepository.js';
import { createRankingRepository } from '../models/rankingRepository.js';
import { createRankRunCommitter } from '../models/rankRunCommit.js';
import { createSerperClient, type SerperClient } from '../rank/serperClient.js';
import { createSerpStore, type SerpStoreOptions } from '../rank/serpStore.js';
import { createDrainer } from './drain.js';
import { closeRedis, connectRedis, createRedis } from './redis.js';
import { createRankQueue, enqueueDue, enqueueKeyword, upsertTickScheduler } from './rankQueue.js';
import { createRankWorker } from './rankWorker.js';

/**
 * Rank tracking's lifecycle inside the API process, in two phases so the server can fail
 * fast on Redis before it starts listening, and start the worker only once it is listening:
 *
 * 1. `connectRanking()`: open and PING two Redis connections (one for the queue, the SERP
 *    cache, lock and credit counter; one for the worker, which blocks on it), and create the
 *    queue. Nothing is processed yet. Fails with REDIS_UNAVAILABLE, closing what it opened.
 * 2. `start()`: start the worker, create/update the tick scheduler (every slot boundary
 *    + 5 min), and tick once now, so keywords that became due while the process was down
 *    (e.g. asleep on Render's free tier) are picked up straight away.
 *
 * On Vercel nothing runs between requests, so `start()` is never called there: `drain()` runs the
 * worker only until the queue is empty (see drain.ts).
 *
 * Shutdown, also in two phases:
 * - `stopWorker(deadline)`: stop taking new jobs and wait for active ones until the
 *   deadline; past it, force-close. A job cut off that way keeps its lease and its BullMQ
 *   lock; the next worker's stalled-job check puts it back in the queue, and the retry either
 *   takes over the lease (same run) or finds it stale.
 * - `close()`: close the queue and both Redis connections. The server calls it only after
 *   the HTTP server has closed, so requests still being answered can use the queue.
 */

/** Grace for active jobs when close() is called without stopWorker() first. */
const CLOSE_GRACE_MS = 1_000;

export interface RankingOptions {
  redisUrl: string;
  serperApiKey: string;
  intervalHours: number;
  dailyCap: number;
  /** Overrides for tests. */
  createSerper?: (apiKey: string) => SerperClient;
  workerOptions?: Partial<WorkerOptions>;
  serpLockOptions?: Pick<SerpStoreOptions, 'lockTtlMs' | 'lockWaitMs' | 'lockPollMs'>;
  backoffMs?: number;
  now?: () => Date;
  /**
   * Prefix for every Redis key rank tracking writes: BullMQ's (default "bull") and the SERP
   * cache, lock and credit counter (default none). Tests use a unique one each.
   */
  keyPrefix?: string;
}

export interface ConnectedRanking {
  readonly queue: Queue;
  /** Starts the worker and the scheduler, and ticks once. */
  start(): Promise<void>;
  /** Instead of start(): runs the worker until the queue is empty, then closes it. */
  drain(): Promise<void>;
  /** Runs one tick now. Returns how many keywords were due. */
  tick(): Promise<number>;
  /** Enqueues one keyword's check for the current slot (e.g. right after it is created). */
  enqueueKeyword(keywordId: ObjectId): Promise<void>;
  /** Stops the worker gracefully until `deadline` (epoch ms). Never throws. */
  stopWorker(deadline: number): Promise<{ jobsCutOff: boolean }>;
  /** Stops the worker at once if still running, then closes the queue and Redis. Never throws. */
  close(): Promise<void>;
}

interface Deps {
  mongo: MongoConnection;
  options: RankingOptions;
  log: (message: string) => void;
  logError: (message: string, err: unknown) => void;
}

/** Resolves true if `promise` settles before `deadline` (epoch ms), false otherwise. */
async function beforeDeadline(promise: Promise<unknown>, deadline: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now()));
  });
  try {
    return await Promise.race([promise.then(() => true), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function connectRanking({
  mongo,
  options,
  log,
  logError,
}: Deps): Promise<ConnectedRanking> {
  const {
    redisUrl,
    serperApiKey,
    intervalHours,
    dailyCap,
    createSerper = (apiKey) => createSerperClient({ apiKey }),
    workerOptions,
    serpLockOptions,
    backoffMs,
    now = () => new Date(),
    keyPrefix,
  } = options;

  const queueRedis: Redis = createRedis(redisUrl, { logError });
  const workerRedis: Redis = createRedis(redisUrl, { logError });
  let queue: Queue | undefined;
  let setup;
  try {
    await connectRedis(queueRedis);
    await connectRedis(workerRedis);
    queue = createRankQueue(queueRedis, keyPrefix);
    await queue.waitUntilReady();

    // One clock everywhere (lease checks, timestamps, the credit day), injectable for tests.
    const keywords = createKeywordRepository(mongo.db, { now });
    const rankings = createRankingRepository(mongo.db, { now });
    setup = {
      queue,
      keywords,
      commit: createRankRunCommitter({ client: mongo.client, keywords, rankings, now }),
      serp: createSerpStore(queueRedis, {
        intervalHours,
        dailyCap,
        now,
        ...(keyPrefix ? { keyPrefix: `${keyPrefix}:` } : {}),
        ...serpLockOptions,
      }),
      serper: createSerper(serperApiKey),
    };
  } catch (err) {
    // Anything that fails after a connection opened closes it again.
    await queue?.close().catch(() => {});
    await closeRedis(workerRedis);
    await closeRedis(queueRedis);
    throw err;
  }
  const { queue: openQueue, keywords, commit, serp, serper } = setup;
  const tick = () =>
    enqueueDue({ queue: openQueue, keywords, intervalHours, now: now(), backoffMs });

  const openWorker = () =>
    createRankWorker({
      connection: workerRedis,
      handler: {
        run: { keywords, commit, serp, serper, intervalHours, now, logError },
        enqueue: tick,
        log,
      },
      logError,
      workerOptions: { ...workerOptions, ...(keyPrefix ? { prefix: keyPrefix } : {}) },
    });

  let worker: Worker | undefined;
  let workerStopping: Promise<{ jobsCutOff: boolean }> | undefined;
  let closing: Promise<void> | undefined;

  async function stopWorker(deadline: number): Promise<{ jobsCutOff: boolean }> {
    if (!worker) return { jobsCutOff: false };
    const running = worker;
    // pause(false) stops fetching new jobs and resolves once the active ones finish. (A
    // graceful close() can't be turned into a forced one later, hence pause first.)
    const finished = await beforeDeadline(running.pause(false), deadline).catch(() => false);
    if (!finished) log('Rank job(s) still running at the shutdown deadline; cutting them off');
    await running
      .close(!finished)
      .catch((err: unknown) => logError('Closing the rank worker failed', err));
    return { jobsCutOff: !finished };
  }

  async function close(): Promise<void> {
    // Not stopped yet (e.g. a failed startup): a short grace, so idle workers close quietly.
    await (workerStopping ??= stopWorker(Date.now() + CLOSE_GRACE_MS));
    await openQueue.close().catch((err: unknown) => logError('Closing the rank queue failed', err));
    await closeRedis(workerRedis);
    await closeRedis(queueRedis);
  }

  return {
    queue: openQueue,
    tick,
    drain: createDrainer({ queue: openQueue, openWorker, log }),
    enqueueKeyword: (keywordId) =>
      enqueueKeyword({ queue: openQueue, keywordId, intervalHours, now: now(), backoffMs }),

    async start() {
      worker = openWorker();
      await worker.waitUntilReady();
      await upsertTickScheduler(openQueue, intervalHours);
      const due = await tick();
      log(`Rank tracking started (every ${intervalHours} h; ${due} keyword(s) due now)`);
    },

    stopWorker: (deadline) => (workerStopping ??= stopWorker(deadline)),
    close: () => (closing ??= close()),
  };
}
