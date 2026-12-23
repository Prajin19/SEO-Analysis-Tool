import { useInfiniteQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { queryKeys, scansApi } from '../api/endpoints';
import { Field } from '../components/Field';
import { EmptyState, ErrorState, FormError, LoadingState } from '../components/States';
import { ScanList } from '../features/scan/ScanList';
import { useDocumentTitle } from '../lib/useDocumentTitle';

const PAGE_SIZE = 20;

export function ScanHistoryPage() {
  useDocumentTitle('Scan history');
  // The filter lives in the URL (?hostname=), so a filtered view can be bookmarked or shared.
  const [params, setParams] = useSearchParams();
  const hostname = params.get('hostname') ?? '';
  const [draft, setDraft] = useState(hostname);

  const scans = useInfiniteQuery({
    queryKey: queryKeys.scans(hostname),
    queryFn: ({ pageParam }) =>
      scansApi.list({ limit: PAGE_SIZE, cursor: pageParam, hostname: hostname || undefined }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

  function applyFilter(event: FormEvent) {
    event.preventDefault();
    const value = draft.trim().toLowerCase();
    setParams(value ? { hostname: value } : {});
  }

  function clearFilter() {
    setDraft('');
    setParams({});
  }

  const items = scans.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <>
      <div className="page-header">
        <h1>Scan history</h1>
        <Link to="/scans/new" className="btn btn--primary">
          New scan
        </Link>
      </div>
      <form onSubmit={applyFilter} className="filter-bar" role="search">
        <Field
          label="Filter by hostname"
          placeholder="example.com"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="submit" className="btn">
          Filter
        </button>
        {hostname && (
          <button type="button" className="btn btn--ghost" onClick={clearFilter}>
            Clear filter
          </button>
        )}
      </form>

      {scans.isPending ? (
        <LoadingState label="Loading scans…" />
      ) : scans.isError && !scans.data ? (
        // Only when nothing loaded at all; a failed "Load more" keeps the list (below).
        <ErrorState error={scans.error} onRetry={() => void scans.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState title={hostname ? `No scans for ${hostname}` : 'No scans yet'}>
          <Link to="/scans/new" className="link-arrow">
            Scan a page
          </Link>
        </EmptyState>
      ) : (
        <div className="card">
          <ScanList scans={items} />
          {scans.isFetchNextPageError && <FormError error={scans.error} />}
          {scans.hasNextPage && (
            <button
              type="button"
              className="btn load-more"
              onClick={() => void scans.fetchNextPage()}
              disabled={scans.isFetchingNextPage}
            >
              {scans.isFetchingNextPage ? 'Loading…' : 'Load more'}
            </button>
          )}
        </div>
      )}
    </>
  );
}
