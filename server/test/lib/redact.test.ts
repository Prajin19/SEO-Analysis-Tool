import { describe, expect, it, vi } from 'vitest';
import { describeError, logErrorRedacted, redactSecrets } from '../../src/lib/redact.js';

describe('redactSecrets / describeError', () => {
  it.each([
    'mongodb+srv://admin:hunter2@cluster0.abcde.mongodb.net/?retryWrites=true',
    'mongodb://admin:hunter2@db.example.com:27017/app',
  ])('removes the connection string %s', (uri) => {
    const text = redactSecrets(`connect failed for ${uri} (timeout)`);
    expect(text).toBe('connect failed for mongodb://<redacted> (timeout)');
    expect(text).not.toContain('hunter2');
  });

  it('describes an error by name and message, redacted', () => {
    const err = new Error('bad auth for mongodb+srv://u:secret@host/x');
    expect(describeError(err)).toBe('Error: bad auth for mongodb://<redacted>');
  });

  it('handles non-Error values', () => {
    expect(describeError('plain text')).toBe('plain text');
  });
});

describe('logErrorRedacted', () => {
  it('prints one redacted line to stderr', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      logErrorRedacted('Startup failed', new Error('auth failed for mongodb://u:secret@h/x'));
      expect(spy).toHaveBeenCalledWith(
        'Startup failed: Error: auth failed for mongodb://<redacted>',
      );
    } finally {
      spy.mockRestore();
    }
  });
});

describe('redactSecrets: Redis URLs', () => {
  it.each([
    'rediss://default:AbC123-upstash-token@eu1-example.upstash.io:6379',
    'redis://user:local-pass@127.0.0.1:6379/0',
    'REDISS://default:tok@host:6379',
  ])('removes %s', (url) => {
    const text = redactSecrets(`connect ECONNREFUSED for ${url} after 3 tries`);
    expect(text).toBe('connect ECONNREFUSED for redis://<redacted> after 3 tries');
  });

  it('still redacts MongoDB URIs alongside Redis ones', () => {
    expect(redactSecrets('a mongodb+srv://u:p@h/x b rediss://d:t@h:1 c')).toBe(
      'a mongodb://<redacted> b redis://<redacted> c',
    );
  });
});
