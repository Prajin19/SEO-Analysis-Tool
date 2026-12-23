import { attachDatabasePool, waitUntil } from '@vercel/functions';
import express from 'express';
import { EnvValidationError, parseVercelEnv } from './config/env.js';
import { sendError } from './controllers/respond.js';
import { describeError } from './lib/redact.js';
import { shouldUseSecureCookies } from './lib/session.js';
import { connectOnDemand, type OnDemandServer } from './onDemand.js';

/**
 * Entry point on Vercel (`vercel.json` points here); `index.ts` is the one everywhere else.
 *
 * Vercel imports this file once per copy and sends it many requests. The first request connects;
 * later ones reuse the connections. If connecting fails, that request gets a 503 and the next one
 * tries again, instead of leaving a broken copy behind.
 */

/** The free plan's scheduler runs once a day, so a keyword is checked once a day. */
const INTERVAL_HOURS = 24;
/** Vercel overwrites X-Forwarded-For with the visitor's address: exactly one trusted proxy. */
const TRUST_PROXY = 1;

function connect(): Promise<OnDemandServer> {
  const env = parseVercelEnv(process.env);
  return connectOnDemand({
    mongoUri: env.MONGODB_URI,
    dbName: env.MONGODB_DB_NAME,
    session: { key: env.JWT_SECRET, secureCookies: shouldUseSecureCookies(env.NODE_ENV) },
    allowedOrigins: env.APP_ORIGINS,
    trustProxy: TRUST_PROXY,
    ranking: {
      redisUrl: env.REDIS_URL,
      serperApiKey: env.SERPER_API_KEY,
      intervalHours: INTERVAL_HOURS,
      dailyCap: env.SERPER_DAILY_CAP,
    },
    reports: {
      redisUrl: env.REDIS_URL,
      gemini: env.GEMINI_API_KEY ? { apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL } : null,
      dailyCap: env.GEMINI_DAILY_CAP,
    },
    cronSecret: env.CRON_SECRET,
    keepAlive: waitUntil,
    onMongoClient: attachDatabasePool,
  });
}

let connected: Promise<OnDemandServer> | undefined;

const entry = express();
entry.disable('x-powered-by');
entry.use(async (req, res) => {
  const attempt = (connected ??= Promise.resolve().then(connect));
  let server: OnDemandServer;
  try {
    server = await attempt;
  } catch (err) {
    if (connected === attempt) connected = undefined; // not a newer attempt's
    // An EnvValidationError lists setting names and rules, never values.
    const reason = err instanceof EnvValidationError ? err.message : describeError(err);
    console.error(`Startup failed: ${reason}`);
    sendError(res, 503, 'UNAVAILABLE', 'The service is starting or misconfigured; try again');
    return;
  }
  server.app(req, res);
});

export default entry;
