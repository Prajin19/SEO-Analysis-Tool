import type { ComparedDays } from '@seo/shared';
import { useQuery } from '@tanstack/react-query';
import { keywordsApi, queryKeys } from '../../api/endpoints';
import { ErrorState, LoadingState } from '../../components/States';
import { RankingChart } from '../keywords/RankingChart';

/** The keyword's ranking over the days a verdict compared. */
export function ChangeChart({
  keywordId,
  compared,
}: {
  keywordId: string;
  compared: ComparedDays;
}) {
  const range = { from: compared.before.from, to: compared.after.to };
  const rankings = useQuery({
    queryKey: queryKeys.rankings(keywordId, range.from, range.to),
    queryFn: () => keywordsApi.rankings(keywordId, range),
  });
  if (rankings.isPending) return <LoadingState label="Loading chart…" />;
  if (rankings.isError) {
    return <ErrorState error={rankings.error} onRetry={() => void rankings.refetch()} />;
  }
  return <RankingChart snapshots={rankings.data} compared={compared} />;
}
