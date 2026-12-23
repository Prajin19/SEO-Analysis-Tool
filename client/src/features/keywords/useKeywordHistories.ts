import type { Keyword, RankingSnapshot } from '@seo/shared';
import { useQueries } from '@tanstack/react-query';
import { keywordsApi, queryKeys } from '../../api/endpoints';
import { localDayRange } from '../../lib/format';

export interface KeywordHistory {
  keyword: Keyword;
  status: 'loading' | 'error' | 'ready';
  /** Newest first; empty until loaded, and when the period has no checks. */
  snapshots: RankingSnapshot[];
  /** Position in the full keyword list, so a keyword keeps its chart colour when others hide. */
  series: number;
}

/**
 * Each keyword's checks since `fromDay`, in the order of `keywords`. One request per keyword (at
 * most 3 are tracked), under the same cache keys as the ranking history page.
 */
export function useKeywordHistories(keywords: Keyword[], fromDay: string): KeywordHistory[] {
  const range = localDayRange(fromDay, '');
  const queries = useQueries({
    queries: keywords.map((keyword) => ({
      queryKey: queryKeys.rankings(keyword.id, range.from, range.to),
      queryFn: () => keywordsApi.rankings(keyword.id, range),
      // Nothing to load before the first check; this turns on by itself once it has finished.
      enabled: keyword.lastCheckedAt !== null,
    })),
  });
  return keywords.map((keyword, series): KeywordHistory => {
    const query = queries[series]!;
    const base = { keyword, series, snapshots: query.data ?? [] };
    if (query.data || keyword.lastCheckedAt === null) return { ...base, status: 'ready' };
    return { ...base, status: query.isError ? 'error' : 'loading' };
  });
}
