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
