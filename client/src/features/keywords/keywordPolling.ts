import type { Keyword } from '@seo/shared';

/**
 * A new keyword's first rank check runs in the background a few seconds after it is created,
 * so the list fetched right after creating it still says "Not checked yet". While a recently
 * created keyword is still waiting for that first check, the keyword list is fetched again
 * every few seconds; once every keyword has a result, polling stops.
 *
 * Only keywords created within the last `FIRST_CHECK_WINDOW_MS` count: a first check can be
 * skipped (the daily Serper cap was reached) or fail, and the page must not poll forever.
 */

export const KEYWORD_POLL_MS = 3_000;
export const FIRST_CHECK_WINDOW_MS = 2 * 60_000;

export function isAwaitingFirstCheck(keyword: Keyword, now: number = Date.now()): boolean {
  return (
    keyword.lastCheckedAt === null && now - Date.parse(keyword.createdAt) < FIRST_CHECK_WINDOW_MS
  );
}

/** For `useQuery`'s `refetchInterval`: poll while a first check is on its way, else stop. */
export function keywordRefetchInterval(keywords: Keyword[] | undefined): number | false {
  return keywords?.some((k) => isAwaitingFirstCheck(k)) ? KEYWORD_POLL_MS : false;
}
