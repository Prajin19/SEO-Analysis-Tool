import { EnvValidationError, loadServerEnv } from './config/env.js';
import { describeError } from './lib/redact.js';
import { shouldUseSecureCookies } from './lib/session.js';
import { startServer } from './server.js';

/**
 * API entry point: load config, start the server, shut down gracefully on SIGINT/SIGTERM.
 * Nothing printed here contains the connection string or any other secret.
 */
async function main(): Promise<void> {
  const env = loadServerEnv();
  const server = await startServer({
    mongoUri: env.MONGODB_URI,
    dbName: env.MONGODB_DB_NAME,
    port: env.PORT,
    session: { key: env.JWT_SECRET, secureCookies: shouldUseSecureCookies(env.NODE_ENV) },
    allowedOrigins: env.APP_ORIGINS,
    trustProxy: env.TRUST_PROXY,
    ranking: {
      redisUrl: env.REDIS_URL,
      serperApiKey: env.SERPER_API_KEY,
      intervalHours: env.RANK_CHECK_INTERVAL_HOURS,
      dailyCap: env.SERPER_DAILY_CAP,
    },
    reports: {
      redisUrl: env.REDIS_URL,
      gemini: env.GEMINI_API_KEY ? { apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL } : null,
      dailyCap: env.GEMINI_DAILY_CAP,
    },
  });
  console.log(
    `API listening on http://localhost:${server.port} (NODE_ENV=${env.NODE_ENV}, database "${env.MONGODB_DB_NAME}")`,
  );

  let shuttingDown = false;
  const onSignal = (signal: NodeJS.Signals) => {
    if (shuttingDown) {
      console.warn(`${signal} received again: exiting immediately`);
      process.exit(1);
    }
    shuttingDown = true;
    console.log(
      `${signal} received: shutting down (waiting for scans, rank checks and reports in progress)...`,
    );
    server.stop().then(
      () => {
        console.log('Shutdown complete');
        process.exitCode = 0;
      },
      (err: unknown) => {
        console.error(`Shutdown failed: ${describeError(err)}`);
        process.exitCode = 1;
      },
    );
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
}

main().catch((err: unknown) => {
  if (err instanceof EnvValidationError) {
    console.error(err.message); // lists variable names and rules, never their values
  } else {
    console.error(`Startup failed: ${describeError(err)}`);
  }
  process.exitCode = 1;
});
