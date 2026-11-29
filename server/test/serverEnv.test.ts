import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  EnvValidationError,
  MIN_JWT_SECRET_BYTES,
  parseEnv,
  parseServerEnv,
} from '../src/config/env.js';

const BASE = { MONGODB_URI: 'mongodb://127.0.0.1:27017' };
const strongSecret = () => randomBytes(32).toString('base64url'); // 43 characters
const valid = (overrides: Record<string, string | undefined> = {}) => ({
  ...BASE,
  JWT_SECRET: strongSecret(),
  APP_ORIGINS: 'http://localhost:5173',
  REDIS_URL: 'redis://127.0.0.1:6379',
  SERPER_API_KEY: randomBytes(20).toString('hex'),
  ...overrides,
});

/** The problems listed in the EnvValidationError, or [] if parsing succeeded. */
function problems(source: Record<string, string | undefined>): string[] {
  try {
    parseServerEnv(source);
    return [];
  } catch (err) {
    expect(err).toBeInstanceOf(EnvValidationError);
    return (err as EnvValidationError).problems;
  }
}

describe('parseServerEnv', () => {
  it('accepts a valid configuration and applies defaults', () => {
    const env = parseServerEnv(valid());
    expect(env).toMatchObject({
      NODE_ENV: 'development',
      PORT: 4000,
      MONGODB_DB_NAME: 'seo_analyzer',
      APP_ORIGINS: ['http://localhost:5173'],
      TRUST_PROXY: 0,
    });
  });

  describe('JWT_SECRET', () => {
    it('decodes base64url (32 random bytes) to the raw key bytes', () => {
      const secret = strongSecret();
      const env = parseServerEnv(valid({ JWT_SECRET: secret }));
      expect(env.JWT_SECRET).toBeInstanceOf(Uint8Array);
      expect(Buffer.from(env.JWT_SECRET).equals(Buffer.from(secret, 'base64url'))).toBe(true);
      expect(env.JWT_SECRET.length).toBe(32);
    });

    it('accepts hex (64 hex characters = 32 bytes) and padded base64url', () => {
      const raw = randomBytes(32);
      expect(parseServerEnv(valid({ JWT_SECRET: raw.toString('hex') })).JWT_SECRET.length).toBe(32);
      const padded = raw.toString('base64'); // standard base64 may contain + and /…
      const urlSafePadded = padded.replace(/\+/g, '-').replace(/\//g, '_'); // …base64url doesn't
      expect(parseServerEnv(valid({ JWT_SECRET: urlSafePadded })).JWT_SECRET.length).toBe(32);
    });

    it.each([
      [undefined, 'JWT_SECRET is required'],
      ['', 'JWT_SECRET is required'],
      [randomBytes(31).toString('base64url'), `at least ${MIN_JWT_SECRET_BYTES} bytes`],
      [randomBytes(31).toString('hex'), `at least ${MIN_JWT_SECRET_BYTES} bytes`],
      ['not base64 because of spaces and !', 'base64url or hex'],
      [randomBytes(32).toString('base64').replace(/[^+/]/, '+') + '/', 'base64url or hex'],
      ['change-me-change-me-change-me-change-me-1234', 'placeholder'],
      ['my-super-secret-jwt-key-for-local-development-only', 'placeholder'],
      ['ExampleKeyExampleKeyExampleKeyExampleKey12345', 'placeholder'],
      ['a'.repeat(64), 'repeated or patterned'],
      ['A'.repeat(64), 'repeated or patterned'],
      ['abab'.repeat(16), 'repeated or patterned'],
      ['0123456789abcdef'.repeat(4), 'repeated or patterned'],
    ])('rejects %j (%s)', (secret, expected) => {
      const found = problems(valid({ JWT_SECRET: secret }));
      expect(found.join('\n')).toContain(expected);
    });

    it('never echoes the secret in the error', () => {
      const weak = 'change-me-please-this-is-not-random-0123456789';
      const err = (() => {
        try {
          parseServerEnv(valid({ JWT_SECRET: weak }));
        } catch (e) {
          return e as Error;
        }
        return null;
      })();
      expect(err?.message).toBeDefined();
      expect(err?.message).not.toContain(weak);
    });
  });

  describe('APP_ORIGINS', () => {
    it('accepts a comma-separated list, trimming, normalizing and de-duplicating', () => {
      const env = parseServerEnv(
        valid({
          APP_ORIGINS: ' http://localhost:5173 , https://App.Example.com/ ,http://localhost:5173',
        }),
      );
      expect(env.APP_ORIGINS).toEqual(['http://localhost:5173', 'https://app.example.com']);
    });

    it.each([
      [undefined, 'APP_ORIGINS is required'],
      ['', 'at least one origin'],
      [' , ', 'at least one origin'],
      ['*', 'exact origins'],
      ['null', 'exact origins'],
      ['https://app.example.com/dashboard', 'exact origins'],
      ['https://app.example.com?x=1', 'exact origins'],
      ['https://user:pass@app.example.com', 'exact origins'],
      ['ftp://files.example.com', 'exact origins'],
      ['app.example.com', 'exact origins'],
      ['http://localhost:5173,https://*.example.com', 'exact origins'],
    ])('rejects %j (%s)', (origins, expected) => {
      expect(problems(valid({ APP_ORIGINS: origins })).join('\n')).toContain(expected);
    });

    it('requires https origins in production', () => {
      expect(
        problems(valid({ NODE_ENV: 'production', APP_ORIGINS: 'http://app.example.com' })).join(),
      ).toContain('must all use https in production');
      expect(
        problems(
          valid({
            NODE_ENV: 'production',
            APP_ORIGINS: 'https://app.example.com',
            REDIS_URL: 'rediss://default:pw@cache.example.com:6379', // TLS is required there
          }),
        ),
      ).toEqual([]);
    });
  });

  describe('TRUST_PROXY', () => {
    it.each([
      [undefined, 0],
      ['0', 0],
      ['1', 1],
      ['2', 2],
    ])('accepts %j as %i proxy hops', (value, hops) => {
      expect(parseServerEnv(valid({ TRUST_PROXY: value })).TRUST_PROXY).toBe(hops);
    });

    it.each(['true', 'yes', '-1', '1.5', '11', 'loopback'])(
      'rejects %j (never "trust everything")',
      (value) => {
        expect(problems(valid({ TRUST_PROXY: value })).join()).toContain('TRUST_PROXY');
      },
    );
  });
});

describe('base parseEnv (used by db:setup) is unchanged', () => {
  it('still accepts a configuration without any auth settings', () => {
    expect(() => parseEnv(BASE)).not.toThrow();
    expect(parseEnv(BASE)).not.toHaveProperty('JWT_SECRET');
  });
});
