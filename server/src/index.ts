import { EnvValidationError, loadEnv } from './config/env.js';

/**
 * Server entry point.
 * Milestone 0: it only proves that configuration loads and validates.
 * Milestone 3 adds the database connection and the Express app here.
 */
function main(): void {
  const env = loadEnv();
  // Never log MONGODB_URI: it contains the database password.
  console.log(`config OK (NODE_ENV=${env.NODE_ENV}, PORT=${env.PORT}, db=${env.MONGODB_DB_NAME})`);
}

try {
  main();
} catch (err) {
  if (err instanceof EnvValidationError) {
    console.error(err.message);
    process.exit(1);
  }
  throw err;
}
