import { describe, expect, it } from 'vitest';
import { EnvValidationError, parseEnv } from '../src/config/env.js';

const VALID_URI = 'mongodb+srv://user:pass@cluster0.example.mongodb.net/?retryWrites=true';

describe('parseEnv', () => {
  it('accepts a minimal valid env and applies defaults', () => {
    const env = parseEnv({ MONGODB_URI: VALID_URI });

    expect(env).toEqual({
      NODE_ENV: 'development',
      PORT: 4000,
      MONGODB_URI: VALID_URI,
      MONGODB_DB_NAME: 'seo_analyzer',
    });
  });

  it('coerces PORT from a string to a number', () => {
    const env = parseEnv({ MONGODB_URI: VALID_URI, PORT: '8080' });
    expect(env.PORT).toBe(8080);
  });

  it('accepts a plain mongodb:// URI (e.g. a local or in-memory server)', () => {
    expect(() => parseEnv({ MONGODB_URI: 'mongodb://127.0.0.1:27017' })).not.toThrow();
  });

  it('fails with a readable message when MONGODB_URI is missing', () => {
    expect(() => parseEnv({})).toThrow(EnvValidationError);
    expect(() => parseEnv({})).toThrow(/MONGODB_URI is required/);
  });

  it('rejects a URI with the wrong scheme', () => {
    expect(() => parseEnv({ MONGODB_URI: 'postgres://localhost/db' })).toThrow(
      /must start with mongodb:\/\/ or mongodb\+srv:\/\//,
    );
  });

  it('rejects an invalid PORT', () => {
    expect(() => parseEnv({ MONGODB_URI: VALID_URI, PORT: 'abc' })).toThrow(/PORT/);
    expect(() => parseEnv({ MONGODB_URI: VALID_URI, PORT: '70000' })).toThrow(/PORT/);
  });

  it('rejects an unknown NODE_ENV', () => {
    expect(() => parseEnv({ MONGODB_URI: VALID_URI, NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
  });

  it('never includes the secret value in the error message', () => {
    const secret = 'sup3r-secret-password';
    try {
      parseEnv({ MONGODB_URI: `https://admin:${secret}@db.example.com` });
      expect.unreachable('parseEnv should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(EnvValidationError);
      expect((err as Error).message).not.toContain(secret);
    }
  });
});
