import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { EnvValidationError, parseEnv, parseServerEnv } from '../src/config/env.js';

const SERPER_KEY = randomBytes(20).toString('hex'); // 40 hex characters, like a real key

/** A valid server configuration with the two required ranking settings. */
const valid = (overrides: Record<string, string | undefined> = {}) => ({
  MONGODB_URI: 'mongodb://127.0.0.1:27017',
  JWT_SECRET: randomBytes(32).toString('base64url'),
  APP_ORIGINS: 'http://localhost:5173',
  REDIS_URL: 'redis://127.0.0.1:6379',
  SERPER_API_KEY: SERPER_KEY,
  ...overrides,
});

function problems(source: Record<string, string | undefined>): string {
  try {
    parseServerEnv(source);
    return '';
  } catch (err) {
    expect(err).toBeInstanceOf(EnvValidationError);
    return (err as EnvValidationError).problems.join('\n');
  }
}

describe('ranking settings (the API server runs the rank worker)', () => {
  it('accepts the required settings and applies the defaults', () => {
    const env = parseServerEnv(valid());
    expect(env.REDIS_URL).toBe('redis://127.0.0.1:6379');
    expect(env.SERPER_API_KEY).toBe(SERPER_KEY);
    expect(env.RANK_CHECK_INTERVAL_HOURS).toBe(6);
    expect(env.SERPER_DAILY_CAP).toBe(50);
  });

  it.each(['REDIS_URL', 'SERPER_API_KEY'])('requires %s (missing or empty)', (name) => {
    expect(problems(valid({ [name]: undefined }))).toContain(`${name} is required`);
    // An empty value, as copied from .env.example, counts as missing.
    expect(problems(valid({ [name]: '' }))).toContain(`${name} is required`);
  });

  it('empty interval and cap values (as copied from .env.example) get the defaults', () => {
    const env = parseServerEnv(valid({ RANK_CHECK_INTERVAL_HOURS: '', SERPER_DAILY_CAP: '' }));
    expect(env.RANK_CHECK_INTERVAL_HOURS).toBe(6);
    expect(env.SERPER_DAILY_CAP).toBe(50);
  });

  it("leaves the scripts' configuration (db:setup) untouched", () => {
    expect(parseEnv({ MONGODB_URI: 'mongodb://127.0.0.1:27017' })).not.toHaveProperty('REDIS_URL');
  });

  describe('REDIS_URL', () => {
    it.each([
      'redis://127.0.0.1:6379',
      'redis://localhost:6379/0',
      'rediss://default:pw@eu1-example.upstash.io:6379',
    ])('accepts %s outside production', (url) => {
      expect(parseServerEnv(valid({ REDIS_URL: url })).REDIS_URL).toBe(url);
    });

    it.each([
      'http://127.0.0.1:6379',
      'redis://',
      'localhost:6379',
      'not a url',
      'mongodb://127.0.0.1',
    ])('rejects %j', (url) => {
      expect(problems(valid({ REDIS_URL: url }))).toContain('redis:// or rediss://');
    });

    it('requires rediss:// (TLS) in production, and accepts it', () => {
      const prod = { NODE_ENV: 'production', APP_ORIGINS: 'https://app.example.com' };
      expect(problems(valid({ ...prod, REDIS_URL: 'redis://cache.example.com:6379' }))).toContain(
        'rediss:// (TLS) in production',
      );
      expect(
        problems(valid({ ...prod, REDIS_URL: 'rediss://default:pw@cache.example.com:6379' })),
      ).toBe('');
    });

    it('never echoes the URL or its password in the error', () => {
      const message = problems(
        valid({ REDIS_URL: 'http://default:hunter2-secret@cache.example.com' }),
      );
      expect(message).not.toContain('hunter2-secret');
      expect(message).not.toContain('cache.example.com');
    });
  });

  describe('SERPER_API_KEY', () => {
    it('accepts a realistic key', () => {
      expect(parseServerEnv(valid({ SERPER_API_KEY: SERPER_KEY })).SERPER_API_KEY).toBe(SERPER_KEY);
    });

    it.each([
      ['too short', 'abc123', 'too short'],
      ['containing spaces', `${SERPER_KEY.slice(0, 20)} ${SERPER_KEY.slice(20)}`, 'spaces'],
      ['a placeholder', 'replace-with-your-serper-api-key-here', 'placeholder'],
      ['an example value', 'example-serper-key-0000000000000000', 'placeholder'],
    ])('rejects a key %s', (_label, key, expected) => {
      const message = problems(valid({ SERPER_API_KEY: key }));
      expect(message).toContain(expected);
      expect(message).not.toContain(key);
    });
  });

  describe('RANK_CHECK_INTERVAL_HOURS', () => {
    it.each([
      ['6', 6],
      ['8', 8],
      ['12', 12],
      ['24', 24],
    ])('accepts %s', (value, hours) => {
      expect(
        parseServerEnv(valid({ RANK_CHECK_INTERVAL_HOURS: value })).RANK_CHECK_INTERVAL_HOURS,
      ).toBe(hours);
    });

    it.each(['1', '3', '4', '5', '7', '18', '48', '0', '-6', '6.5', 'six'])(
      'rejects %j (must divide 24 and allow at most 4 checks a day)',
      (value) => {
        expect(problems(valid({ RANK_CHECK_INTERVAL_HOURS: value }))).toContain(
          'RANK_CHECK_INTERVAL_HOURS',
        );
      },
    );
  });

  describe('SERPER_DAILY_CAP', () => {
    it.each([
      ['1', 1],
      ['50', 50],
      ['10000', 10_000],
    ])('accepts %s', (value, cap) => {
      expect(parseServerEnv(valid({ SERPER_DAILY_CAP: value })).SERPER_DAILY_CAP).toBe(cap);
    });

    it.each(['0', '-1', '2.5', '10001', 'lots'])('rejects %j', (value) => {
      expect(problems(valid({ SERPER_DAILY_CAP: value }))).toContain('SERPER_DAILY_CAP');
    });
  });
});

describe('report settings (Milestone 6)', () => {
  const GEMINI_KEY = randomBytes(20).toString('hex');

  it('needs no Gemini key, and applies the model and cap defaults', () => {
    const env = parseServerEnv(valid());
    expect(env.GEMINI_API_KEY).toBeUndefined();
    expect(env.GEMINI_MODEL).toBe('gemini-3.5-flash-lite');
    expect(env.GEMINI_DAILY_CAP).toBe(200);
  });

  it('treats an empty GEMINI_API_KEY (as copied from .env.example) as not set', () => {
    expect(parseServerEnv(valid({ GEMINI_API_KEY: '' })).GEMINI_API_KEY).toBeUndefined();
  });

  it('accepts a real-looking key, another model and another cap', () => {
    const env = parseServerEnv(
      valid({
        GEMINI_API_KEY: GEMINI_KEY,
        GEMINI_MODEL: 'gemini-3.8-flash',
        GEMINI_DAILY_CAP: '20',
      }),
    );
    expect(env.GEMINI_API_KEY).toBe(GEMINI_KEY);
    expect(env.GEMINI_MODEL).toBe('gemini-3.8-flash');
    expect(env.GEMINI_DAILY_CAP).toBe(20);
  });

  it.each([
    [{ GEMINI_API_KEY: 'short' }, /GEMINI_API_KEY looks too short/],
    [
      { GEMINI_API_KEY: 'your-gemini-key-placeholder-123' },
      /GEMINI_API_KEY looks like a placeholder/,
    ],
    [{ GEMINI_MODEL: 'models/../x' }, /GEMINI_MODEL must be a model id/],
    [{ GEMINI_DAILY_CAP: '0' }, /GEMINI_DAILY_CAP must be at least 1/],
    [{ GEMINI_DAILY_CAP: '1.5' }, /GEMINI_DAILY_CAP must be a whole number/],
  ])('rejects %o', (overrides, message) => {
    expect(problems(valid(overrides))).toMatch(message);
  });

  it('never puts the key value in an error message', () => {
    const key = 'placeholder-but-long-enough-key';
    expect(problems(valid({ GEMINI_API_KEY: key }))).not.toContain(key);
  });
});
