import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';
import {
  ALLOWED_INTERVAL_HOURS,
  DEFAULT_INTERVAL_HOURS,
  isAllowedInterval,
} from '../rank/slots.js';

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
 * Real environment variables (e.g. set by the host in production) take precedence over the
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

// ---------------------------------------------------------------------------------------------
/** What Vercel sends as `Authorization: Bearer …` when it calls the daily endpoint. */
const CronSecretSchema = z
  .string({ error: 'CRON_SECRET is required on Vercel (see docs/REFERENCE.md)' })
  .regex(/^[A-Za-z0-9_-]{32,}$/, 'CRON_SECRET must be at least 32 letters, digits, - or _');

// Rank tracking (Milestone 5). The API server runs the ranking worker, so REDIS_URL and
// SERPER_API_KEY are required. An empty value (e.g. `REDIS_URL=` copied from .env.example)
// counts as "not set", so it gets the "is required" message rather than a format error.
// ---------------------------------------------------------------------------------------------

const emptyAsUnset = (value: unknown) => (value === '' ? undefined : value);

function isRedisUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'redis:' || url.protocol === 'rediss:') && url.hostname !== '';
  } catch {
    return false;
  }
}

const RedisUrlSchema = z.preprocess(
  emptyAsUnset,
  z
    .string({
      error: 'REDIS_URL is required: redis://localhost:6379 locally (see server/.env.example)',
    })
    .refine(isRedisUrl, { message: 'REDIS_URL must be a redis:// or rediss:// URL with a host' }),
);

const SerperApiKeySchema = z.preprocess(
  emptyAsUnset,
  z
    .string({ error: 'SERPER_API_KEY is required (serper.dev dashboard, see server/.env.example)' })
    .min(20, 'SERPER_API_KEY looks too short to be a real key')
    .regex(/^\S+$/, 'SERPER_API_KEY must not contain spaces')
    .refine((value) => !PLACEHOLDER_WORDS.some((word) => value.toLowerCase().includes(word)), {
      message: 'SERPER_API_KEY looks like a placeholder',
    }),
);

const RankIntervalSchema = z.preprocess(
  emptyAsUnset,
  z.coerce
    .number({
      error: `RANK_CHECK_INTERVAL_HOURS must be one of ${ALLOWED_INTERVAL_HOURS.join(', ')}`,
    })
    .refine(isAllowedInterval, {
      message: `RANK_CHECK_INTERVAL_HOURS must be one of ${ALLOWED_INTERVAL_HOURS.join(', ')} (divides 24, at most 4 checks a day)`,
    })
    .default(DEFAULT_INTERVAL_HOURS),
);

const SerperDailyCapSchema = z.preprocess(
  emptyAsUnset,
  z.coerce
    .number({ error: 'SERPER_DAILY_CAP must be a whole number' })
    .int('SERPER_DAILY_CAP must be a whole number')
    .min(1, 'SERPER_DAILY_CAP must be at least 1')
    .max(10_000, 'SERPER_DAILY_CAP must be at most 10000')
    .default(50),
);

// ---------------------------------------------------------------------------------------------
// Reports (Milestone 6). GEMINI_API_KEY is optional: without it every report is the rules-based
// report, so the app works (and its tests run) with no AI account at all.
// ---------------------------------------------------------------------------------------------

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

const GeminiApiKeySchema = z.preprocess(
  emptyAsUnset,
  z
    .string()
    .min(20, 'GEMINI_API_KEY looks too short to be a real key')
    .regex(/^\S+$/, 'GEMINI_API_KEY must not contain spaces')
    .refine((value) => !PLACEHOLDER_WORDS.some((word) => value.toLowerCase().includes(word)), {
      message: 'GEMINI_API_KEY looks like a placeholder',
    })
    .optional(),
);

const GeminiModelSchema = z.preprocess(
  emptyAsUnset,
  z
    .string()
    .regex(
      /^[a-z0-9][a-z0-9.-]{0,63}$/,
      'GEMINI_MODEL must be a model id such as gemini-3.5-flash-lite (lowercase letters, digits, dots, dashes)',
    )
    .default(DEFAULT_GEMINI_MODEL),
);

const GeminiDailyCapSchema = z.preprocess(
  emptyAsUnset,
  z.coerce
    .number({ error: 'GEMINI_DAILY_CAP must be a whole number' })
    .int('GEMINI_DAILY_CAP must be a whole number')
    .min(1, 'GEMINI_DAILY_CAP must be at least 1')
    .max(10_000, 'GEMINI_DAILY_CAP must be at most 10000')
    .default(200),
);

export const serverEnvSchema = envSchema
  .extend({
    JWT_SECRET: JwtSecretSchema,
    /** Browser origins allowed to make state-changing requests (CSRF Origin check). */
    APP_ORIGINS: AppOriginsSchema,
    /**
     * How many reverse proxies sit in front of the server (e.g. 1 behind one proxy), so the client's
     * IP can be taken from X-Forwarded-For. 0 trusts no proxy. It is never "trust everything":
     * that would let any client spoof its IP and get around per-IP rate limits.
     */
    TRUST_PROXY: z.coerce
      .number({ error: 'TRUST_PROXY must be a whole number of proxy hops (0 = none)' })
      .int('TRUST_PROXY must be a whole number of proxy hops (0 = none)')
      .min(0, 'TRUST_PROXY must be 0 or more')
      .max(10, 'TRUST_PROXY must be at most 10')
      .default(0),
    /** Redis for the job queue: redis:// locally, rediss:// (TLS, e.g. Upstash) in production. */
    REDIS_URL: RedisUrlSchema,
    /** Serper.dev API key for rank lookups. Never logged. */
    SERPER_API_KEY: SerperApiKeySchema,
    /** Hours between rank checks per keyword: 6, 8, 12 or 24 (default 6). */
    RANK_CHECK_INTERVAL_HOURS: RankIntervalSchema,
    /** Most Serper requests allowed per UTC day, across the whole app (default 50). */
    SERPER_DAILY_CAP: SerperDailyCapSchema,
    /** Gemini API key for AI reports; optional (without it, reports are rules-based). Never logged. */
    GEMINI_API_KEY: GeminiApiKeySchema,
    /** Gemini model id (default gemini-3.5-flash-lite). */
    GEMINI_MODEL: GeminiModelSchema,
    /** Most Gemini calls per UTC day, across the whole app (default 200). */
    GEMINI_DAILY_CAP: GeminiDailyCapSchema,
  })
  .refine(
    (env) =>
      env.NODE_ENV !== 'production' ||
      env.APP_ORIGINS.every((origin) => origin.startsWith('https://')),
    { message: 'APP_ORIGINS must all use https in production', path: ['APP_ORIGINS'] },
  )
  .refine((env) => env.NODE_ENV !== 'production' || env.REDIS_URL.startsWith('rediss://'), {
    message: 'REDIS_URL must use rediss:// (TLS) in production',
    path: ['REDIS_URL'],
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;

/** The server on Vercel: the same settings plus the secret for the daily endpoint. */
export const vercelEnvSchema = serverEnvSchema.and(z.object({ CRON_SECRET: CronSecretSchema }));

export type VercelEnv = z.infer<typeof vercelEnvSchema>;

/**
 * Validates the settings on Vercel. NODE_ENV is always production there (Secure cookies, TLS
 * Redis, https origins), whatever the dashboard says.
 */
export function parseVercelEnv(source: Record<string, string | undefined>): VercelEnv {
  return parseWith(vercelEnvSchema, { ...source, NODE_ENV: 'production' });
}

/** Validates the API server's configuration (base settings plus auth and proxy settings). */
export function parseServerEnv(source: Record<string, string | undefined>): ServerEnv {
  return parseWith(serverEnvSchema, source);
}

/** Like `loadEnv()`, but for the API server, which also needs JWT_SECRET and APP_ORIGINS. */
export function loadServerEnv(): ServerEnv {
  loadDotenv({ path: new URL('../../.env', import.meta.url), quiet: true });
  return parseServerEnv(process.env);
}
