import { describe, expect, it } from 'vitest';
import { createInFlightTracker } from '../../src/lib/inFlight.js';

const deferred = () => {
  let resolve!: () => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe('createInFlightTracker', () => {
  it('is idle immediately when nothing is tracked', async () => {
    expect(await createInFlightTracker().waitForIdle(10)).toBe(true);
  });

  it('counts tracked work and becomes idle when all of it settles', async () => {
    const tracker = createInFlightTracker();
    const a = deferred();
    const b = deferred();
    void tracker.track(a.promise);
    tracker.track(b.promise).catch(() => {});
    expect(tracker.count).toBe(2);

    const idle = tracker.waitForIdle(1000);
    a.resolve();
    b.reject(new Error('fails too')); // failures count as finished
    expect(await idle).toBe(true);
    expect(tracker.count).toBe(0);
  });

  it('returns the original promise unchanged', async () => {
    const tracker = createInFlightTracker();
    await expect(tracker.track(Promise.resolve(42))).resolves.toBe(42);
    await expect(tracker.track(Promise.reject(new Error('x')))).rejects.toThrow('x');
  });

  it('reports false if work is still running at the timeout', async () => {
    const tracker = createInFlightTracker();
    const slow = deferred();
    void tracker.track(slow.promise);
    expect(await tracker.waitForIdle(20)).toBe(false);
    expect(tracker.count).toBe(1);
    slow.resolve();
  });
});
