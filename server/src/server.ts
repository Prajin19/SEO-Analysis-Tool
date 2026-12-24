import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from './app.js';
import {
  connectMongo,
  ensureRankIndexes,
  ensureScanIndexes,
  ensureUserIndexes,
  type MongoConnection,
} from './db/mongo.js';
import { createInFlightTracker } from './lib/inFlight.js';
import { logErrorRedacted } from './lib/redact.js';
import type { SessionConfig } from './lib/session.js';
import { createScanRepository } from './models/scanRepository.js';
import { createSafeHttp, type SafeHttpClient } from './net/safeHttp.js';
import { connectRanking, type ConnectedRanking, type RankingOptions } from './queue/ranking.js';
import { connectPageScans, type ConnectedPageScans } from './queue/pageScans.js';
import { connectReports, type ConnectedReports, type ReportOptions } from './queue/reports.js';
import { markInterruptedScans } from './services/interruptedScanCleanup.js';
import { createScanService } from './services/scanService.js';

/**
 * Starting and stopping the API server.
 *
 * **Startup order:** connect to MongoDB → create indexes (scans, users, keywords, rankings)
 * → interrupted-scan cleanup → connect Redis and PING it (fail fast, rank tracking) → create
 * the safeHttp client → start Express → start the rank worker and scheduler, and tick once.
 * Cleanup runs before the server accepts requests, so it can't touch a scan started by this
 * process. If any step fails, everything already opened is closed again, in reverse order.
 * Scans stay synchronous; rank checks and reports (Milestone 6) run in the background, each
 * with its own BullMQ queue and worker, started after the server is listening. So do the daily scans
 * of pages linked to keywords, which run whenever rank tracking does: they exist to be compared
 * with it, and use the same Redis.
 *
 * **Graceful shutdown (`stop()`):**
 * 1. Stop accepting new connections, closing idle keep-alive connections as they appear.
 *    At the same time, stop the rank worker from taking new jobs.
 * 2. Wait for scans and rank jobs in progress to finish (and be saved), even scans whose
 *    client has already disconnected, for up to `shutdownGraceMs` (45 s, longer than a
 *    worst-case scan).
 * 3. Then force-close any connections that remain, and cut off unfinished rank jobs.
 * 4. Close the rank queue and Redis, then the HTTP client (or, past the deadline, abort its
 *    outbound requests), then MongoDB.
 *
 * A scan still unfinished at the deadline is cut off. It either records itself as failed
 * before MongoDB closes, or stays `running` and is marked INTERRUPTED by the next startup's
 * cleanup, so it never stays `running` for good. A rank job cut off at the deadline keeps its
 * lease; BullMQ's stalled-job check re-queues it and the retry recovers (see queue/ranking.ts).
 */

export const DEFAULT_SHUTDOWN_GRACE_MS = 45_000;

export interface StartServerOptions {
  mongoUri: string;
  dbName: string;
  /** Port to listen on; 0 picks a free one (tests). */
  port: number;
  host?: string;
  /** Session signing key and cookie settings. */
  session: SessionConfig;
  /** Exact origins allowed to make state-changing requests (APP_ORIGINS). */
  allowedOrigins: readonly string[];
  /** Proxy hops to trust for the client IP (TRUST_PROXY); default 0. */
  trustProxy?: number;
  /**
   * Rank tracking (Redis, queue, worker, scheduler). The API entry point always passes it;
   * tests of the HTTP API that don't need Redis leave it out.
   */
  ranking?: RankingOptions;
  /** Report generation (queue + worker). Left out by tests that don't need it. */
  reports?: ReportOptions;
  shutdownGraceMs?: number;
  log?: (message: string) => void;
  logError?: (message: string, err: unknown) => void;
  /** Overrides for tests. */
  connect?: typeof connectMongo;
  createHttp?: () => SafeHttpClient;
}

export interface RunningServer {
  /** The port actually listened on. */
  port: number;
  /** Gracefully shuts down. Safe to call more than once. */
  stop(): Promise<void>;
}

export async function startServer(options: StartServerOptions): Promise<RunningServer> {
  const {
    shutdownGraceMs = DEFAULT_SHUTDOWN_GRACE_MS,
    log = (message) => console.log(message),
    logError = logErrorRedacted,
    connect = connectMongo,
    createHttp = () => createSafeHttp(),
  } = options;

  let mongo: MongoConnection | undefined;
  let http: SafeHttpClient | undefined;
  let ranking: ConnectedRanking | undefined;
  let reports: ConnectedReports | undefined;
  let pageScans: ConnectedPageScans | undefined;
  let server: Server | undefined;

  try {
    mongo = await connect(options.mongoUri, options.dbName);
    await ensureScanIndexes(mongo.db);
    await ensureUserIndexes(mongo.db); // the unique email index guarantees one account per email
    await ensureRankIndexes(mongo.db); // unique runId (one row per slot) and the keyword limits

    const interrupted = await markInterruptedScans(createScanRepository(mongo.db));
    if (interrupted > 0) log(`Marked ${interrupted} interrupted scan(s) as failed`);

    if (options.ranking) {
      // Fails fast (REDIS_UNAVAILABLE) before the server starts listening.
      ranking = await connectRanking({ mongo, options: options.ranking, log, logError });
    }
    if (options.reports) {
      reports = await connectReports({ db: mongo.db, options: options.reports, log, logError });
    }

    http = createHttp();
    const inFlight = createInFlightTracker();
    if (options.ranking) {
      // The same scan as POST /api/scans, but without a report: no AI call for a daily check.
      const { createScan } = createScanService({
        repo: createScanRepository(mongo.db),
        http,
        logError,
        inFlight,
      });
      const { redisUrl, keyPrefix, now } = options.ranking;
      pageScans = await connectPageScans({
        db: mongo.db,
        options: { redisUrl, keyPrefix, now },
        createScan,
        log,
        logError,
      });
    }
    const rankChecks = ranking;
    const reportQueue = reports;
    const pageScanQueue = pageScans;
    const app = createApp({
      db: mongo.db,
      http,
      session: options.session,
      allowedOrigins: options.allowedOrigins,
      trustProxy: options.trustProxy,
      logError,
      inFlight,
      // New keywords get their first check enqueued at once. Without rank tracking (only
      // HTTP tests leave it out; index.ts always enables it) they wait for a future tick.
      enqueueRankCheck: rankChecks ? (keywordId) => rankChecks.enqueueKeyword(keywordId) : null,
      enqueueReport: reportQueue ? (scanId) => reportQueue.enqueue(scanId) : null,
      enqueuePageScan: pageScanQueue ? (owner, url) => pageScanQueue.enqueue(owner, url) : null,
    });
    if (!ranking) log('Rank tracking is disabled: no ranking options were given');
    const openServer = await listen(app, options.port, options.host);
    server = openServer;
    const { port } = openServer.address() as AddressInfo;

    await ranking?.start();
    await reports?.start();
    await pageScans?.start();

    const openMongo = mongo;
    const openHttp = http;
    const openRanking = ranking;
    const openReports = reports;
    const openPageScans = pageScans;
    let stopping: Promise<void> | undefined;

    async function shutdown(): Promise<void> {
      const deadline = Date.now() + shutdownGraceMs;

      // 1. Stop accepting connections; keep closing ones that go idle. In parallel, stop the
      //    rank worker taking new jobs and let its active jobs finish until the deadline.
      const serverClosed = closeServer(openServer);
      const idleSweep = setInterval(() => openServer.closeIdleConnections(), 250);
      const workerStopped = openRanking?.stopWorker(deadline);
      const reportWorkerStopped = openReports?.stopWorker(deadline);
      const pageScanWorkerStopped = openPageScans?.stopWorker(deadline);

      // 2. Wait for scans in progress (including ones whose client has left).
      const allFinished = await inFlight.waitForIdle(shutdownGraceMs);
      if (!allFinished) {
        log(
          `${inFlight.count} scan(s) still running after ${shutdownGraceMs} ms; ` +
            'stopping them (any left running are marked interrupted on the next start)',
        );
      }

      // 3. Force-close whatever is still open once the deadline has passed.
      const forceClose = setTimeout(
        () => openServer.closeAllConnections(),
        Math.max(0, deadline - Date.now()),
      );
      await serverClosed;
      clearTimeout(forceClose);
      clearInterval(idleSweep);

      // 4. The rank queue and Redis (now that no request can use them), then outbound
      //    connections, then the database. Past the deadline, outbound requests are aborted
      //    (destroy), because close() would wait for them to finish.
      await workerStopped;
      await reportWorkerStopped;
      await pageScanWorkerStopped;
      await openRanking?.close();
      await openReports?.close();
      await openPageScans?.close();
      await (allFinished ? openHttp.close() : openHttp.destroy());
      await openMongo.close();
    }

    return {
      port,
      stop: () => (stopping ??= shutdown()),
    };
  } catch (err) {
    // Startup failed part-way: close whatever was opened, newest first.
    if (server) {
      const openServer = server;
      await new Promise<void>((resolve) => {
        openServer.close(() => resolve());
        openServer.closeAllConnections();
      });
    }
    await pageScans?.close();
    await reports?.close();
    await ranking?.close();
    await http
      ?.close()
      .catch((closeErr: unknown) => logError('Closing HTTP client failed', closeErr));
    await mongo?.close().catch((closeErr: unknown) => logError('Closing MongoDB failed', closeErr));
    throw err;
  }
}

function listen(app: ReturnType<typeof createApp>, port: number, host?: string): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = host === undefined ? app.listen(port) : app.listen(port, host);
    server.once('listening', () => {
      server.off('error', reject);
      resolve(server);
    });
    server.once('error', reject); // e.g. EADDRINUSE
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeIdleConnections();
  });
}
