import type { Keyword } from '@seo/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { keywordsApi, queryKeys } from '../api/endpoints';
import { EmptyState, ErrorState, FormError, LoadingState } from '../components/States';
import { countryName } from '../features/keywords/countries';
import { KeywordForm } from '../features/keywords/KeywordForm';
import { PeriodPicker } from '../features/keywords/PeriodPicker';
import { DEFAULT_PERIOD, parsePeriod, periodStartDay } from '../features/keywords/periods';
import { PositionText } from '../features/keywords/PositionText';
import { compareChanges, describeChange, type SortDirection } from '../features/keywords/rankStats';
import { useKeywordChanges, type KeywordChange } from '../features/keywords/useKeywordChanges';
import { formatDate, formatDateTime } from '../lib/format';
import { keywordRefetchInterval } from '../features/keywords/keywordPolling';
import { useDocumentTitle } from '../lib/useDocumentTitle';

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

export function KeywordsPage() {
  useDocumentTitle('Keywords');
  const keywords = useQuery({
    queryKey: queryKeys.keywords,
    queryFn: keywordsApi.list,
    refetchInterval: (query) => keywordRefetchInterval(query.state.data),
  });

  return (
    <>
      <h1>Keywords</h1>
      <p className="muted">
        Rankings are checked on a fixed UTC schedule (every 6 hours by default: 00, 06, 12 and 18
        UTC). Times below are shown in your time zone ({timeZone}).
      </p>
      {keywords.isPending ? (
        <LoadingState label="Loading keywords…" />
      ) : keywords.isError ? (
        <ErrorState error={keywords.error} onRetry={() => void keywords.refetch()} />
      ) : (
        <>
          <KeywordForm count={keywords.data.length} />
          {keywords.data.length === 0 ? (
            <EmptyState title="No keywords tracked yet">
              <p>Add one above to start building its ranking history.</p>
            </EmptyState>
          ) : (
            <KeywordTable keywords={keywords.data} />
          )}
        </>
      )}
    </>
  );
}

function KeywordTable({ keywords }: { keywords: Keyword[] }) {
  const queryClient = useQueryClient();
  // The period lives in the URL (?period=7), like the app's other filters.
  const [params, setParams] = useSearchParams();
  const period = parsePeriod(params.get('period'));
  const fromDay = periodStartDay(period);
  const changes = useKeywordChanges(keywords, fromDay);
  // null keeps the API's order (oldest keyword first) until the user sorts.
  const [sort, setSort] = useState<SortDirection | null>(null);

  const rows = keywords.map((keyword, i) => ({ keyword, change: changes[i]! }));
  if (sort) {
    rows.sort((a, b) =>
      compareChanges(a.change.stats?.change ?? null, b.change.stats?.change ?? null, sort),
    );
  }

  const remove = useMutation({
    mutationFn: keywordsApi.remove,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: queryKeys.keywords }),
  });

  function confirmDelete(keyword: Keyword) {
    if (window.confirm(`Stop tracking “${keyword.term}” for ${keyword.targetDomain}?`)) {
      remove.mutate(keyword.id);
    }
  }

  return (
    <section className="card" aria-labelledby="tracked">
      <h2 id="tracked">Tracked keywords</h2>
      <PeriodPicker
        value={period}
        onChange={(next) =>
          setParams(next === DEFAULT_PERIOD ? {} : { period: String(next) }, { replace: true })
        }
      />
      <FormError error={remove.error} />
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">Keyword</th>
              <th scope="col">Domain</th>
              <th scope="col">Country</th>
              <th scope="col">Last position</th>
              <th scope="col" aria-sort={sort ?? 'none'}>
                <button
                  type="button"
                  className="sort-button"
                  onClick={() => setSort(sort === 'descending' ? 'ascending' : 'descending')}
                >
                  Change
                  <span aria-hidden="true">
                    {sort === null ? '↕' : sort === 'descending' ? '↓' : '↑'}
                  </span>
                </button>
              </th>
              <th scope="col">Last checked</th>
              <th scope="col">Next check</th>
              <th scope="col">
                <span className="visually-hidden">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ keyword, change }) => (
              <tr key={keyword.id}>
                <th scope="row">
                  <Link to={`/keywords/${keyword.id}?from=${fromDay}`}>{keyword.term}</Link>
                </th>
                <td>{keyword.targetDomain}</td>
                <td>{countryName(keyword.country)}</td>
                <td>
                  <PositionText keyword={keyword} />
                </td>
                <td>
                  <ChangeCell change={change} />
                </td>
                <td>{formatDateTime(keyword.lastCheckedAt)}</td>
                <td>{formatDateTime(keyword.nextCheckAt)}</td>
                <td>
                  <button
                    type="button"
                    className="btn btn--small btn--danger"
                    onClick={() => confirmDelete(keyword)}
                    disabled={remove.isPending && remove.variables === keyword.id}
                    aria-label={`Delete ${keyword.term}`}
                  >
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** The change and the day it is measured from, which can be later than the period's start. */
function ChangeCell({ change: { status, stats } }: { change: KeywordChange }) {
  if (status === 'loading') return <span className="muted">Loading…</span>;
  if (status === 'error') return <span className="muted">Couldn’t load</span>;
  if (!stats?.change) return <span className="muted">Not enough checks</span>;
  const { text, tone } = describeChange(stats.change);
  return (
    <>
      <span className={tone ? `change change--${tone}` : 'change'}>{text}</span>
      <br />
      <span className="item__meta">since {formatDate(stats.since)}</span>
    </>
  );
}
