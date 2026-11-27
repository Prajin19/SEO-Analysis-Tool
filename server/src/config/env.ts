import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';

/**
 * The single source of truth for configuration.
 *
 * Every environment variable the server uses is declared here, with its type, default and
 * validation rule. The rest of the code imports a typed `Env` object instead of reading
 * `process.env` (where everything is `string | undefined`). Bad config therefore fails once,
 * at startup, with a clear message, not later as a confusing runtime error.
 */
export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  // Environment variables are always strings; `coerce` turns "4000" into the number 4000.
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),

  MONGODB_URI: z
    .string({ error: 'MONGODB_URI is required (see server/.env.example)' })
    .regex(/^mongodb(\+srv)?:\/\/\S+$/, 'MONGODB_URI must start with mongodb:// or mongodb+srv://'),

  MONGODB_DB_NAME: z.string().min(1).default('seo_analyzer'),
});

export type Env = z.infer<typeof envSchema>;

/** Thrown when configuration is invalid. The message never contains the actual values. */
export class EnvValidationError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid environment configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'EnvValidationError';
  }
}

/**
 * Pure function: validates a plain object of variables.
 * It takes the source as a parameter so tests can pass fake values without touching
 * the real process.
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    // Report only the variable name and rule, never the received value: it may be a secret.
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`,
    );
    throw new EnvValidationError(problems);
  }
  return result.data;
}

/**
 * Loads `server/.env` (if present) into process.env, then validates.
 * Real environment variables (e.g. set by Render in production) take precedence over the
 * file, because dotenv does not override variables that already exist.
 */
export function loadEnv(): Env {
  loadDotenv({ path: new URL('../../.env', import.meta.url), quiet: true });
  return parseEnv(process.env);
}
