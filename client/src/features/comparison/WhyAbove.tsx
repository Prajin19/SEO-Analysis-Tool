import type { Keyword } from '@seo/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ApiError } from '../../api/client';
import { keywordsApi, queryKeys } from '../../api/endpoints';
import { ErrorState, FormError, LoadingState } from '../../components/States';
import { OBSTACLES } from './comparisonText';
import { ComparisonView } from './ComparisonView';

/** The ranking has moved since the page was opened, so the stored answer is asked for again. */
const isOutdated = (error: unknown) =>
  error instanceof ApiError && error.code === 'COMPARISON_NOT_POSSIBLE';

/**
 * "Why are they above me?" on a keyword's page. Pages are read only when the button is pressed:
 * most of them belong to other people. Opening the page shows the last result.
 */
export function WhyAbove({ keyword }: { keyword: Keyword }) {
  const queryClient = useQueryClient();
  const queryKey = queryKeys.comparison(keyword.id);
  const latest = useQuery({ queryKey, queryFn: () => keywordsApi.comparison(keyword.id) });
  const compare = useMutation({
    mutationFn: () => keywordsApi.compare(keyword.id),
    onSuccess: (result) => queryClient.setQueryData(queryKey, result),
    onError: (error) => {
      if (isOutdated(error)) void queryClient.invalidateQueries({ queryKey });
    },
  });
  const { obstacle, comparison } = latest.data ?? { obstacle: null, comparison: null };

  return (
    <section className="card stack" aria-labelledby="why-above">
      <div className="card__header">
        <h2 id="why-above">Why are they above me?</h2>
        {latest.isSuccess && obstacle === null && (
          <button
            type="button"
            className={comparison ? 'btn' : 'btn btn--primary'}
            onClick={() => compare.mutate()}
            disabled={compare.isPending}
          >
            {compare.isPending ? 'Comparing…' : comparison ? 'Compare again' : 'Compare the pages'}
          </button>
        )}
      </div>
      {compare.isPending && <LoadingState label="Reading the pages, about 20 seconds at most…" />}
      {!isOutdated(compare.error) && <FormError error={compare.error} />}

      {latest.isPending ? (
        <LoadingState label="Loading comparison…" />
      ) : latest.isError ? (
        <ErrorState error={latest.error} onRetry={() => void latest.refetch()} />
      ) : (
        <>
          {obstacle && <p>{OBSTACLES[obstacle]}</p>}
          {comparison ? (
            <ComparisonView term={keyword.term} comparison={comparison}>
              <p>
                {keyword.pageUrl ? (
                  <>
                    Fixed something? <Link to="/changes">See if it worked</Link>
                  </>
                ) : (
                  'Going to fix something? Watch your page below first, to see if it works.'
                )}
              </p>
            </ComparisonView>
          ) : (
            !obstacle && (
              <p className="muted">
                Reads your page and up to three pages above it, and lists what most of those have
                that yours doesn’t. Up to 5 times an hour.
              </p>
            )
          )}
        </>
      )}
    </section>
  );
}
