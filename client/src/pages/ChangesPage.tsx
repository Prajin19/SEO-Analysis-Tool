import type { Keyword } from '@seo/shared';
import { useQueries, useQuery } from '@tanstack/react-query';
import { lazy, Suspense } from 'react';
import { Link } from 'react-router';
import { keywordsApi, queryKeys } from '../api/endpoints';
import { EmptyState, ErrorState, FormError, LoadingState } from '../components/States';
import { ChangeCard, shortAddress } from '../features/changes/ChangeCard';
import { useDocumentTitle } from '../lib/useDocumentTitle';

// Loaded on demand: the chart library is most of the bundle, and the text doesn't need it.
const ChangeChart = lazy(() =>
  import('../features/changes/ChangeChart').then((m) => ({ default: m.ChangeChart })),
);

type WatchedKeyword = Keyword & { pageUrl: string };

/** "Did my fix work?": every change to a watched page, and what the ranking did afterwards. */
export function ChangesPage() {
  useDocumentTitle('Changes');
  const keywords = useQuery({ queryKey: queryKeys.keywords, queryFn: keywordsApi.list });
  const watched = keywords.data?.filter((k): k is WatchedKeyword => k.pageUrl !== null);

  return (
    <>
      <h1>Changes</h1>
      <p className="muted">
        What changed on the pages you watch, and whether their ranking moved afterwards. A verdict
        says what happened after a change, not that the change caused it.
      </p>
      {keywords.isError ? (
        <ErrorState error={keywords.error} onRetry={() => void keywords.refetch()} />
      ) : watched === undefined ? (
        <LoadingState label="Loading changes…" />
      ) : watched.length === 0 ? (
        <EmptyState title="No watched pages yet">
          <p>
            Open a keyword and choose the page you want to rank for it. The page is then scanned
            once a day, and its changes appear here.
          </p>
          <p>
            <Link to="/keywords">Choose a keyword</Link>
          </p>
        </EmptyState>
      ) : (
        <ChangeList watched={watched} />
      )}
    </>
  );
}

function ChangeList({ watched }: { watched: WatchedKeyword[] }) {
  const results = useQueries({
    queries: watched.map(({ id }) => ({
      queryKey: queryKeys.changes(id),
      queryFn: () => keywordsApi.changes(id),
    })),
  });
  if (results.some((result) => result.isPending)) return <LoadingState label="Loading changes…" />;

  const items = watched
    .flatMap((keyword, i) => (results[i]?.data?.items ?? []).map((change) => ({ keyword, change })))
    .sort((a, b) => Date.parse(b.change.seenAt) - Date.parse(a.change.seenAt));
  const failed = watched.filter((_, i) => results[i]?.isError);

  return (
    <>
      {failed.map(({ id, term }) => (
        <FormError key={id} error={`The changes for “${term}” couldn’t be loaded.`} />
      ))}
      {items.map(({ keyword, change }) => (
        <ChangeCard
          key={`${keyword.id} ${change.seenAt}`}
          keyword={<Link to={`/keywords/${keyword.id}`}>{keyword.term}</Link>}
          pageUrl={keyword.pageUrl}
          change={change}
          renderChart={(compared) => (
            <Suspense fallback={<LoadingState label="Loading chart…" />}>
              <ChangeChart keywordId={keyword.id} compared={compared} />
            </Suspense>
          )}
        />
      ))}
      {items.length === 0 && failed.length === 0 && (
        <EmptyState title="No changes found yet">
          <p>These pages are scanned once a day. An edit shows up here after the next scan.</p>
          <ul className="plain-list">
            {watched.map(({ id, pageUrl }) => (
              <li key={id} className="url">
                {shortAddress(pageUrl)}
              </li>
            ))}
          </ul>
        </EmptyState>
      )}
    </>
  );
}
