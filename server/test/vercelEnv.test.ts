import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseVercelEnv } from '../src/config/env.js';

const VALID = {
  MONGODB_URI: 'mongodb+srv://user:pass@cluster.example.net/',
  JWT_SECRET: randomBytes(32).toString('hex'),
  APP_ORIGINS: 'https://app.example.com',
  REDIS_URL: 'rediss://default:pass@redis.example.net:6379',
  SERPER_API_KEY: 'a'.repeat(20) + '1234567890abcdef1234',
  CRON_SECRET: randomBytes(32).toString('base64url'),
};

describe('parseVercelEnv', () => {
  it('accepts valid settings and always runs in production mode', () => {
    expect(parseVercelEnv({ ...VALID, NODE_ENV: 'development' }).NODE_ENV).toBe('production');
  });

  it.each([
    ['a missing CRON_SECRET', { CRON_SECRET: undefined }, /CRON_SECRET is required/],
    ['a short CRON_SECRET', { CRON_SECRET: 'short' }, /at least 32/],
    ['a Redis without TLS', { REDIS_URL: 'redis://redis.example.net:6379' }, /rediss/],
    ['an http origin', { APP_ORIGINS: 'http://app.example.com' }, /https/],
  ])('rejects %s', (_name, change, message) => {
    expect(() => parseVercelEnv({ ...VALID, ...change })).toThrow(message);
  });
});
