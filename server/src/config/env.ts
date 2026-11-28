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

/** Validates `source` against `schema`, reporting only variable names and rules. */
function parseWith<T extends z.ZodType>(
  schema: T,
  source: Record<string, string | undefined>,
): z.output<T> {
  const result = schema.safeParse(source);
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
 * Pure function: validates a plain object of variables.
 * It takes the source as a parameter so tests can pass fake values without touching
 * the real process.
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  return parseWith(envSchema, source);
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

// ---------------------------------------------------------------------------------------------
// API server configuration. It needs more than the scripts (db:setup) do, so it has its own
// schema: the scripts keep working without auth settings.
// ---------------------------------------------------------------------------------------------

/** Minimum decoded JWT secret size: 32 bytes = 256 bits, the HS256 key size. */
export const MIN_JWT_SECRET_BYTES = 32;

/** Words that mark a copied example value instead of a generated secret. */
const PLACEHOLDER_WORDS = [
  'change',
  'secret',
  'example',
  'placeholder',
  'replace',
  'password',
  'default',
  'sample',
  'insert',
];

/**
 * Decodes a secret written as hex (an even number of 0-9a-f) or base64url (A-Z a-z 0-9 - _,
 * optional = padding). Hex is tried first, because hex text is also valid base64url text.
 */
function decodeSecret(value: string): Uint8Array | null {
  if (/^[0-9a-fA-F]+$/.test(value) && value.length % 2 === 0) return Buffer.from(value, 'hex');
  if (/^[A-Za-z0-9_-]+={0,2}$/.test(value)) {
    return Buffer.from(value.replace(/=+$/, ''), 'base64url');
  }
  return null;
}

const JwtSecretSchema = z
  .string({ error: 'JWT_SECRET is required (see server/.env.example for how to generate one)' })
  .min(1, 'JWT_SECRET is required (see server/.env.example for how to generate one)')
  .refine((value) => decodeSecret(value) !== null, {
    message: 'JWT_SECRET must be base64url or hex encoded',
  })
  .refine((value) => (decodeSecret(value)?.length ?? 0) >= MIN_JWT_SECRET_BYTES, {
    message: `JWT_SECRET must decode to at least ${MIN_JWT_SECRET_BYTES} bytes`,
  })
  .refine((value) => !PLACEHOLDER_WORDS.some((word) => value.toLowerCase().includes(word)), {
    message: 'JWT_SECRET looks like a placeholder; generate a random one',
  })
  .refine(
    // 32 random bytes almost always contain about 30 different byte values; fewer than 16
    // means a repeated or patterned value such as "aaaa…" or "abab…".
    (value) => new Set(decodeSecret(value) ?? []).size >= 16,
    { message: 'JWT_SECRET is repeated or patterned; generate a random one' },
  )
  // Only reached when every check above passed, so decoding succeeds. The decoded bytes are
  // the HMAC key; the text form isn't kept.
  .transform((value) => decodeSecret(value) as Uint8Array);

/**
 * Accepts exactly a scheme + host (+ port), such as https://app.example.com.
 * Wildcards are rejected explicitly: the URL parser accepts "*" in a hostname, but the Origin
 * check is an exact match, so "https://*.example.com" would silently match nothing.
 */
function isExactOrigin(value: string): boolean {
  if (value.includes('*')) return false;
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      url.username === '' &&
      url.password === '' &&
      url.pathname === '/' &&
      url.search === '' &&
      url.hash === ''
    );
  } catch {
    return false;
  }
}

const AppOriginsSchema = z
  .string({
    error: 'APP_ORIGINS is required: a comma-separated list such as http://localhost:5173',
  })
  .transform((value) =>
    value
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== ''),
  )
  .pipe(
    z
      .array(
        z
          .string()
          .refine(isExactOrigin, {
            message:
              'APP_ORIGINS entries must be exact origins (scheme://host[:port]) with no path, ' +
              'query, wildcard or credentials',
          })
          .transform((value) => new URL(value).origin),
      )
      .min(1, 'APP_ORIGINS must list at least one origin'),
  )
  .transform((origins) => [...new Set(origins)]);

export const serverEnvSchema = envSchema
  .extend({
    JWT_SECRET: JwtSecretSchema,
    /** Browser origins allowed to make state-changing requests (CSRF Origin check). */
    APP_ORIGINS: AppOriginsSchema,
    /**
     * How many reverse proxies sit in front of the server (e.g. 1 on Render), so the client's
     * IP can be taken from X-Forwarded-For. 0 trusts no proxy. It is never "trust everything":
     * that would let any client spoof its IP and get around per-IP rate limits.
     */
    TRUST_PROXY: z.coerce
      .number({ error: 'TRUST_PROXY must be a whole number of proxy hops (0 = none)' })
      .int('TRUST_PROXY must be a whole number of proxy hops (0 = none)')
      .min(0, 'TRUST_PROXY must be 0 or more')
      .max(10, 'TRUST_PROXY must be at most 10')
      .default(0),
  })
  .refine(
    (env) =>
      env.NODE_ENV !== 'production' ||
      env.APP_ORIGINS.every((origin) => origin.startsWith('https://')),
    { message: 'APP_ORIGINS must all use https in production', path: ['APP_ORIGINS'] },
  );

export type ServerEnv = z.infer<typeof serverEnvSchema>;

/** Validates the API server's configuration (base settings plus auth and proxy settings). */
export function parseServerEnv(source: Record<string, string | undefined>): ServerEnv {
  return parseWith(serverEnvSchema, source);
}

/** Like `loadEnv()`, but for the API server, which also needs JWT_SECRET and APP_ORIGINS. */
export function loadServerEnv(): ServerEnv {
  loadDotenv({ path: new URL('../../.env', import.meta.url), quiet: true });
  return parseServerEnv(process.env);
}
