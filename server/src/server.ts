import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from './app.js';
import {
  connectMongo,
  ensureScanIndexes,
  ensureUserIndexes,
  type MongoConnection,
} from './db/mongo.js';
import { createInFlightTracker } from './lib/inFlight.js';
import { logErrorRedacted } from './lib/redact.js';
import type { SessionConfig } from './lib/session.js';
import { createScanRepository } from './models/scanRepository.js';
import { createSafeHttp, type SafeHttpClient } from './net/safeHttp.js';
import { markInterruptedScans } from './services/interruptedScanCleanup.js';

/**
 * Starting and stopping the API server.
 *
 * **Startup order:** connect to MongoDB → create indexes (scans, users) → interrupted-scan cleanup → create
 * the safeHttp client → start Express. Cleanup runs before the server accepts requests, so
 * it can't touch a scan started by this process. If any step fails, everything already
 * opened is closed again, in reverse order.
 *
 * **Graceful shutdown (`stop()`):**
 * 1. Stop accepting new connections, closing idle keep-alive connections as they appear.
 * 2. Wait for scans in progress to finish and be saved, even scans whose client has already
 *    disconnected, for up to `shutdownGraceMs` (45 s, longer than a worst-case scan).
 * 3. Then force-close any connections that remain.
 * 4. Close the HTTP client (or, past the deadline, abort its outbound requests), then MongoDB.
 *
 * A scan still unfinished at the deadline is cut off. It either records itself as failed
 * before MongoDB closes, or stays `running` and is marked INTERRUPTED by the next startup's
 * cleanup, so it never stays `running` for good.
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

  try {
    mongo = await connect(options.mongoUri, options.dbName);
    await ensureScanIndexes(mongo.db);
    await ensureUserIndexes(mongo.db); // the unique email index guarantees one account per email

    const interrupted = await markInterruptedScans(createScanRepository(mongo.db));
    if (interrupted > 0) log(`Marked ${interrupted} interrupted scan(s) as failed`);

    http = createHttp();
    const inFlight = createInFlightTracker();
    const app = createApp({
      db: mongo.db,
      http,
      session: options.session,
      allowedOrigins: options.allowedOrigins,
      trustProxy: options.trustProxy,
      logError,
      inFlight,
    });
    const server = await listen(app, options.port, options.host);
    const { port } = server.address() as AddressInfo;

    const openMongo = mongo;
    const openHttp = http;
    let stopping: Promise<void> | undefined;

    async function shutdown(): Promise<void> {
      const deadline = Date.now() + shutdownGraceMs;

      // 1. Stop accepting connections; keep closing ones that go idle.
      const serverClosed = closeServer(server);
      const idleSweep = setInterval(() => server.closeIdleConnections(), 250);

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
        () => server.closeAllConnections(),
        Math.max(0, deadline - Date.now()),
      );
      await serverClosed;
      clearTimeout(forceClose);
      clearInterval(idleSweep);

      // 4. Release outbound connections, then the database. Past the deadline, outbound
      //    requests are aborted (destroy), because close() would wait for them to finish.
      await (allFinished ? openHttp.close() : openHttp.destroy());
      await openMongo.close();
    }

    return {
      port,
      stop: () => (stopping ??= shutdown()),
    };
  } catch (err) {
    // Startup failed part-way: close whatever was opened, newest first.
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
