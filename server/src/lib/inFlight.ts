/**
 * Counts work that is still in progress, so shutdown can wait for it.
 *
 * Used for scans: a scan keeps running even if its client disconnects, so "no open HTTP
 * connections" doesn't mean "no scans running". Shutdown waits on this tracker instead,
 * so a scan isn't cut off by closing the database underneath it.
 */
export interface InFlightTracker {
  /** Registers `work` until it settles, and returns it unchanged. */
  track<T>(work: Promise<T>): Promise<T>;
  /** Number of tracked tasks still running. */
  readonly count: number;
  /** Resolves true once nothing is running, or false if `timeoutMs` passes first. */
  waitForIdle(timeoutMs: number): Promise<boolean>;
}

export function createInFlightTracker(): InFlightTracker {
  let count = 0;
  let waiters: (() => void)[] = [];

  const settle = () => {
    count--;
    if (count === 0) {
      const ready = waiters;
      waiters = [];
      for (const wake of ready) wake();
    }
  };

  return {
    get count() {
      return count;
    },

    track(work) {
      count++;
      // Both callbacks are handled here, so this side branch can never become an unhandled
      // rejection. The caller still receives (and handles) the original promise.
      work.then(settle, settle);
      return work;
    },

    waitForIdle(timeoutMs) {
      if (count === 0) return Promise.resolve(true);
      return new Promise((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          resolve(true);
        };
        const timer = setTimeout(() => {
          waiters = waiters.filter((w) => w !== wake);
          resolve(false);
        }, timeoutMs);
        waiters.push(wake);
      });
    },
  };
}
