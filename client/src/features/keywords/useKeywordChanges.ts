import type { Keyword } from '@seo/shared';
import { useQueries } from '@tanstack/react-query';
import { keywordsApi, queryKeys } from '../../api/endpoints';
import { localDayRange } from '../../lib/format';
import { historyStats, type HistoryStats } from './rankStats';

export interface KeywordChange {
  status: 'loading' | 'error' | 'ready';
  /** null until loaded, and when the period has no checks. */
  stats: HistoryStats | null;
}

/**
 * Each keyword's ranking statistics since `fromDay`, in the order of `keywords`. One request per
 * keyword (at most 3 are tracked), under the same cache keys as the ranking history page.
 */
export function useKeywordChanges(keywords: Keyword[], fromDay: string): KeywordChange[] {
  const range = localDayRange(fromDay, '');
  return useQueries({
    queries: keywords.map((keyword) => ({
      queryKey: queryKeys.rankings(keyword.id, range.from, range.to),
      queryFn: () => keywordsApi.rankings(keyword.id, range),
      // Nothing to load before the first check; this turns on by itself once it has finished.
      enabled: keyword.lastCheckedAt !== null,
    })),
  }).map((query, i): KeywordChange => {
    if (query.data) return { status: 'ready', stats: historyStats(query.data) };
    if (keywords[i]?.lastCheckedAt === null) return { status: 'ready', stats: null };
    return { status: query.isError ? 'error' : 'loading', stats: null };
  });
}
