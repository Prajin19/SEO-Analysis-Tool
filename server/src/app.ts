import express, { type Express } from 'express';
import type { Db } from 'mongodb';
import { createHealthController } from './controllers/healthController.js';
import type { InFlightTracker } from './lib/inFlight.js';
import { logErrorRedacted } from './lib/redact.js';
import { createScansController } from './controllers/scansController.js';
import { createErrorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { createScanRepository } from './models/scanRepository.js';
import type { SafeHttpClient } from './net/safeHttp.js';
import { createHealthRouter } from './routes/health.js';
import { createScansRouter } from './routes/scans.js';
import { createScanService, type ScanFunction } from './services/scanService.js';

export interface AppDeps {
  /** The database to use (Atlas in production, an in-memory server in tests). */
  db: Db;
  /** The SSRF-guarded HTTP client used for every scan request. */
  http: SafeHttpClient;
  /** Override the scanner (tests only); defaults to the real runScan(). */
  scan?: ScanFunction;
  /** Where errors are logged (default: console). */
  logError?: (message: string, err: unknown) => void;
  /** Tracks scans in progress; the server passes its own so shutdown can wait for them. */
  inFlight?: InFlightTracker;
}

/**
 * Builds the Express app. Everything it depends on is passed in, so tests can run the real
 * app against an in-memory database and a local test server, without opening a port.
 * It doesn't connect, listen or clean up; `server.ts` owns that lifecycle.
 */
export function createApp({
  db,
  http,
  scan,
  logError = logErrorRedacted,
  inFlight,
}: AppDeps): Express {
  const service = createScanService({
    repo: createScanRepository(db),
    http,
    scan,
    logError,
    inFlight,
  });

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' })); // a scan request is just { "url": "..." }

  app.use('/api/health', createHealthRouter(createHealthController(db)));
  app.use('/api/scans', createScansRouter(createScansController(service)));

  app.use(notFoundHandler);
  app.use(createErrorHandler(logError));
  return app;
}
