import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import type { Db } from 'mongodb';
import { createAuthController } from './controllers/authController.js';
import { createChangesController } from './controllers/changesController.js';
import { createComparisonController } from './controllers/comparisonController.js';
import { createCronController, type CronOptions } from './controllers/cronController.js';
import { createHealthController } from './controllers/healthController.js';
import { createKeywordsController } from './controllers/keywordsController.js';
import { createScansController } from './controllers/scansController.js';
import type { InFlightTracker } from './lib/inFlight.js';
import { logErrorRedacted } from './lib/redact.js';
import type { SessionConfig } from './lib/session.js';
import { createCsrfProtection } from './middleware/csrf.js';
import { createErrorHandler, notFoundHandler } from './middleware/errorHandler.js';
import {
  createAuthRateLimit,
  createCreationRateLimit,
  DEFAULT_RATE_LIMITS,
  type RateLimitConfig,
  type RateLimitStore,
} from './middleware/rateLimit.js';
import { createRequireAuth } from './middleware/requireAuth.js';
import { createComparisonRepository } from './models/comparisonRepository.js';
import { createKeywordRepository } from './models/keywordRepository.js';
import { createRankingRepository } from './models/rankingRepository.js';
import { createScanRepository } from './models/scanRepository.js';
import { createUserRepository } from './models/userRepository.js';
import type { SafeHttpClient } from './net/safeHttp.js';
import { createAuthRouter } from './routes/auth.js';
import { createCronRouter } from './routes/cron.js';
import { createHealthRouter } from './routes/health.js';
import { createKeywordsRouter } from './routes/keywords.js';
import { createScansRouter } from './routes/scans.js';
import { createAuthService } from './services/authService.js';
import { createChangesService } from './services/changesService.js';
import { createComparisonService } from './services/comparisonService.js';
import {
  createKeywordService,
  type EnqueuePageScan,
  type EnqueueRankCheck,
} from './services/keywordService.js';
import {
  createScanService,
  type EnqueueReport,
  type ScanFunction,
} from './services/scanService.js';

export interface AppDeps {
  /** The database to use (Atlas in production, an in-memory server in tests). */
  db: Db;
  /** The SSRF-guarded HTTP client used for every scan and comparison. */
  http: SafeHttpClient;
  /** Session signing key and cookie settings (from loadServerEnv()). Required: no default. */
  session: SessionConfig;
  /** Exact origins allowed to make state-changing requests (APP_ORIGINS). Required. */
  allowedOrigins: readonly string[];
  /**
   * Number of reverse proxies in front of the server (TRUST_PROXY), used to find the client IP
   * for rate limiting. 0 = trust none. Never "trust all". Default 0.
   */
  trustProxy?: number;
  /** Rate limits; tests may raise or lower them. Default: the production limits. */
  rateLimits?: Partial<RateLimitConfig>;
  /** Shares rate-limit counts between processes. Default: this process's memory. */
  rateLimitStore?: RateLimitStore;
  /** The daily maintenance endpoint, for hosts that can't run a timer. Default: no endpoint. */
  cron?: CronOptions;
  /** Override the scanner (tests only); defaults to the real runScan(). */
  scan?: ScanFunction;
  /** bcrypt work factor (tests only, to stay fast); defaults to the production cost. */
  bcryptCost?: number;
  /** Where errors are logged (default: console). */
  logError?: (message: string, err: unknown) => void;
  /** Tracks scans in progress; the server passes its own so shutdown can wait for them. */
  inFlight?: InFlightTracker;
  /**
   * Enqueues a new keyword's first rank check. Deliberately required (not optional), so no
   * caller can leave it out by accident: the API server passes the queue's function, and
   * only callers without rank tracking (HTTP tests without Redis) pass `null`.
   */
  enqueueRankCheck: EnqueueRankCheck | null;
  /** Queues a completed scan's report; null or left out: no reports (reportStatus stays null). */
  enqueueReport?: EnqueueReport | null;
  /** Queues the first scan of a page linked to a keyword; null or left out: no page scans. */
  enqueuePageScan?: EnqueuePageScan | null;
}

/**
 * Builds the Express app. Everything it depends on is passed in, so tests can run the real
 * app against an in-memory database and a local test server, without opening a port.
 * It doesn't connect, listen or clean up; `server.ts` owns that lifecycle.
 */
export function createApp({
  db,
  http,
  session,
  allowedOrigins,
  trustProxy = 0,
  rateLimits,
  rateLimitStore,
  cron,
  scan,
  bcryptCost,
  logError = logErrorRedacted,
  inFlight,
  enqueueRankCheck,
  enqueueReport = null,
  enqueuePageScan = null,
}: AppDeps): Express {
  const users = createUserRepository(db);
  const requireAuth = createRequireAuth({ users, key: session.key });
  const authService = createAuthService({ users, bcryptCost });
  const scanService = createScanService({
    repo: createScanRepository(db),
    http,
    scan,
    logError,
    inFlight,
    enqueueReport,
  });

  const keywords = createKeywordRepository(db);
  const rankings = createRankingRepository(db);
  const changesService = createChangesService({
    keywords,
    rankings,
    scans: createScanRepository(db),
  });
  const comparisonService = createComparisonService({
    keywords,
    rankings,
    comparisons: createComparisonRepository(db),
    http,
  });
  const keywordService = createKeywordService({
    keywords,
    rankings,
    enqueueRankCheck,
    enqueuePageScan,
    logError,
  });

  const limits = { ...DEFAULT_RATE_LIMITS, ...rateLimits };

  const app = express();
  app.disable('x-powered-by');
  // How many proxy hops to trust for req.ip. 0 → false (the socket address is the client),
  // which also lets the rate limiter warn if X-Forwarded-For shows up unexpectedly.
  app.set('trust proxy', trustProxy === 0 ? false : trustProxy);
  app.use(createCsrfProtection({ allowedOrigins })); // before parsing: rejected bodies are never read
  app.use(express.json({ limit: '16kb' })); // requests are small JSON bodies
  app.use(cookieParser());

  app.use('/api/health', createHealthRouter(createHealthController(db))); // public
  app.use(
    '/api/auth',
    createAuthRouter(
      createAuthController(authService, session),
      requireAuth,
      createAuthRateLimit(limits, rateLimitStore),
    ),
  );
  app.use(
    '/api/scans',
    createScansRouter(
      createScansController(scanService),
      requireAuth,
      createCreationRateLimit('scans', limits, rateLimitStore),
    ),
  );
  app.use(
    '/api/keywords',
    createKeywordsRouter(
      createKeywordsController(keywordService),
      createChangesController(changesService),
      createComparisonController(comparisonService),
      requireAuth,
      // The same per-user rule as scan creation (10 per hour), with its own counter. This is
      // baseline abuse protection only: it does not by itself keep users from exhausting the
      // shared daily Serper cap (SERPER_DAILY_CAP), which is enforced separately.
      createCreationRateLimit('keywords', limits, rateLimitStore),
      createCreationRateLimit('pages', limits, rateLimitStore),
      createCreationRateLimit('comparisons', limits, rateLimitStore),
    ),
  );
  if (cron) app.use('/api/cron', createCronRouter(createCronController(cron)));

  app.use(notFoundHandler);
  app.use(createErrorHandler(logError));
  return app;
}
