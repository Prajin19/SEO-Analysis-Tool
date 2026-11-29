import type { SerpResult } from '../../src/rank/serperClient.js';
import { SerpStoreError, type SerpStore } from '../../src/rank/serpStore.js';

/**
 * An in-memory SerpStore with the same contract as the Redis one (src/rank/serpStore.ts,
 * tested against a real Redis in serpStore.test.ts): cache first; one fetch per run at a
 * time (concurrent callers share it); a credit is counted before each fetch and the fetch
 * is refused over the cap; the first response stored for a run wins.
 */
export function createFakeSerpStore({ dailyCap = 50 }: { dailyCap?: number } = {}) {
  const cache = new Map<string, SerpResult>();
  const inFlight = new Map<string, Promise<SerpResult>>();
  let creditsUsed = 0;

  const store: SerpStore = {
    getCached: async (runId) => cache.get(runId) ?? null,

    async reserveCredit() {
      if (creditsUsed >= dailyCap) return false;
      creditsUsed++;
      return true;
    },

    async getOrFetch(runId, fetch) {
      const hit = cache.get(runId);
      if (hit) return hit;
      const running = inFlight.get(runId);
      if (running) return running;

      const attempt = (async () => {
        if (!(await store.reserveCredit())) {
          throw new SerpStoreError(
            'SERPER_DAILY_CAP_REACHED',
            'The daily Serper limit was reached',
          );
        }
        const result = await fetch();
        if (!cache.has(runId)) cache.set(runId, result);
        return cache.get(runId) as SerpResult;
      })().finally(() => inFlight.delete(runId));
      inFlight.set(runId, attempt);
      return attempt;
    },
  };

  return { store, cache, creditsUsed: () => creditsUsed };
}
