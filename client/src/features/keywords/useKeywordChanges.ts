import type { Keyword } from '@seo/shared';
import { historyStats, type HistoryStats } from './rankStats';
import { useKeywordHistories, type KeywordHistory } from './useKeywordHistories';

export interface KeywordChange {
  status: KeywordHistory['status'];
  /** null until loaded, and when the period has no checks. */
  stats: HistoryStats | null;
}

/** Each keyword's ranking statistics since `fromDay`, in the order of `keywords`. */
export function useKeywordChanges(keywords: Keyword[], fromDay: string): KeywordChange[] {
  return useKeywordHistories(keywords, fromDay).map(({ status, snapshots }) => ({
    status,
    stats: historyStats(snapshots),
  }));
}
