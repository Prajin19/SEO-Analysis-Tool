import type { Express } from 'express';
import type { Redis } from 'ioredis';
import type { MongoClient } from 'mongodb';
import { RedisStore, type RedisReply } from 'rate-limit-redis';
import { createApp, type AppDeps } from './app.js';
import {
  connectMongo,
  ensureRankIndexes,
  ensureScanIndexes,
  ensureUserIndexes,
  type MongoConnection,
} from './db/mongo.js';
import { logErrorRedacted } from './lib/redact.js';
import type { SessionConfig } from './lib/session.js';
import { createScanRepository } from './models/scanRepository.js';
import { createSafeHttp, type SafeHttpClient } from './net/safeHttp.js';
import { connectRanking, type ConnectedRanking, type RankingOptions } from './queue/ranking.js';
import { closeRedis, connectRedis, createRedis } from './queue/redis.js';
import { connectPageScans, type ConnectedPageScans } from './queue/pageScans.js';
import { connectReports, type ConnectedReports, type ReportOptions } from './queue/reports.js';
import { markInterruptedScans } from './services/interruptedScanCleanup.js';
import { createScanService } from './services/scanService.js';

/**
 * The same API as `server.ts`, for a host that only runs while a request is being handled and may
 * run several copies at once (Vercel; decision 029). What differs from a long-running server:
 *
 * - **Workers run on demand.** Creating a scan or a keyword queues its job as usual, then runs the
 *   queue's worker until the queue is empty. `keepAlive` asks the host to stay up for that after
 *   the response has been sent.
 * - **A daily call replaces the timers.** `/api/cron/daily` queues due rank checks, the linked
 *   pages' daily scans and any report left open, and runs them.
 * - **Nothing assumes it is alone.** Rate limits are counted in Redis, and only scans too old to
 *   still be running are marked interrupted.
 */

/** A request is cut off after 5 minutes, so a scan "running" for longer than this is dead. */
const INTERRUPTED_AFTER_MS = 10 * 60 * 1000;
/** Closes idle database connections before the host suspends the process. */
const MONGO_MAX_IDLE_MS = 10_000;

export interface OnDemandOptions {
  mongoUri: string;
  dbName: string;
  session: SessionConfig;
  allowedOrigins: readonly string[];
  trustProxy: number;
  ranking: RankingOptions;
  reports: ReportOptions;
  cronSecret: string;
  /** Keeps the process running until `work` settles, even after the response. */
  keepAlive: (work: Promise<unknown>) => void;
  /** Lets the host manage idle database connections. */
  onMongoClient?: (client: MongoClient) => void;
  log?: (message: string) => void;
  logError?: (message: string, err: unknown) => void;
  /** Overrides for tests. */
  createHttp?: () => SafeHttpClient;
  scan?: AppDeps['scan'];
  /** Prefix for the rate-limit keys (the queues have their own `keyPrefix`). */
  limitPrefix?: string;
  /** Prefix for the page-scan queue's keys. */
  pageScanKeyPrefix?: string;
}

export interface OnDemandServer {
  app: Express;
  /** Waits for background work, then closes every connection (tests). */
  close(): Promise<void>;
}

export async function connectOnDemand(options: OnDemandOptions): Promise<OnDemandServer> {
  const {
    keepAlive,
    log = (message) => console.log(message),
    logError = logErrorRedacted,
    createHttp = () => createSafeHttp(),
    limitPrefix = 'limit:',
  } = options;

  let mongo: MongoConnection | undefined;
  let ranking: ConnectedRanking | undefined;
  let reports: ConnectedReports | undefined;
  let pageScans: ConnectedPageScans | undefined;
  let http: SafeHttpClient | undefined;
  const limitRedis: Redis = createRedis(options.ranking.redisUrl, { logError });

  async function closeAll(): Promise<void> {
    await pageScans?.close();
    await reports?.close();
    await ranking?.close();
    await closeRedis(limitRedis);
    await http?.close();
    await mongo?.close();
  }

  try {
    mongo = await connectMongo(options.mongoUri, options.dbName, {
      maxIdleTimeMS: MONGO_MAX_IDLE_MS,
    });
    options.onMongoClient?.(mongo.client);
    const { db } = mongo;
    await Promise.all([
      ensureScanIndexes(db),
      ensureUserIndexes(db),
      ensureRankIndexes(db),
      connectRedis(limitRedis),
    ]);
    const cutoff = new Date(Date.now() - INTERRUPTED_AFTER_MS);
    const interrupted = await markInterruptedScans(createScanRepository(db), cutoff);
    if (interrupted > 0) log(`Marked ${interrupted} interrupted scan(s) as failed`);

    const openRanking = await connectRanking({ mongo, options: options.ranking, log, logError });
    ranking = openRanking;
    const openReports = await connectReports({ db, options: options.reports, log, logError });
    reports = openReports;
    http = createHttp();
    // The same scan as POST /api/scans, but without a report: no AI call for a daily check.
    const { createScan } = createScanService({
      repo: createScanRepository(db),
      http,
      scan: options.scan,
      logError,
    });
    const openPageScans = await connectPageScans({
      db,
      options: { redisUrl: options.ranking.redisUrl, keyPrefix: options.pageScanKeyPrefix },
      createScan,
      log,
      logError,
    });
    pageScans = openPageScans;

    const background = new Set<Promise<void>>();
    /** Runs a queue in the background; its errors are logged, and its jobs stay in Redis. */
    function runInBackground(name: string, drain: () => Promise<void>): void {
      const work = drain()
        .catch((err: unknown) => logError(`Running the ${name} queue failed`, err))
        .finally(() => background.delete(work));
      background.add(work);
      keepAlive(work);
    }

    const app = createApp({
      db,
      http,
      session: options.session,
      allowedOrigins: options.allowedOrigins,
      trustProxy: options.trustProxy,
      logError,
      scan: options.scan,
      rateLimitStore: (name) =>
        new RedisStore({
          prefix: `${limitPrefix}${name}:`,
          sendCommand: (command: string, ...args: string[]) =>
            limitRedis.call(command, ...args) as Promise<RedisReply>,
        }),
      async enqueueRankCheck(keywordId) {
        await openRanking.enqueueKeyword(keywordId);
        runInBackground('rank-check', openRanking.drain);
      },
      async enqueueReport(scanId) {
        await openReports.enqueue(scanId);
        runInBackground('report', openReports.drain);
      },
      async enqueuePageScan(owner, url) {
        await openPageScans.enqueue(owner, url);
        runInBackground('page-scan', openPageScans.drain);
      },
      cron: {
        secret: options.cronSecret,
        async runDaily() {
          const due = await openRanking.tick();
          const open = await openReports.requeueOpen();
          const pages = await openPageScans.tick();
          log(`Daily run: ${due} keyword(s) due, ${open} open report(s), ${pages} linked page(s)`);
          await Promise.all([openRanking.drain(), openReports.drain(), openPageScans.drain()]);
        },
      },
    });

    return {
      app,
      async close() {
        await Promise.all(background);
        await closeAll();
      },
    };
  } catch (err) {
    await closeAll().catch((closeErr: unknown) => logError('Closing connections failed', closeErr));
    throw err;
  }
}
