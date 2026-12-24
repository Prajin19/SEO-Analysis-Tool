import type { RankingSnapshot } from '@seo/shared';
import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { keywordsApi, queryKeys } from '../api/endpoints';
import { Field } from '../components/Field';
import { EmptyState, ErrorState, FormError, LoadingState } from '../components/States';
import { StatTile, StatTiles } from '../components/StatTile';
import { ChangeMarkerList } from '../features/changes/ChangeMarkerList';
import { changeMarkers } from '../features/changes/changeMarkers';
import { WhyAbove } from '../features/comparison/WhyAbove';
import { updateMarkers } from '../features/keywords/algorithmUpdates';
import { countryName } from '../features/keywords/countries';
import { PeriodPicker } from '../features/keywords/PeriodPicker';
import { PERIODS, periodStartDay, type Period } from '../features/keywords/periods';
import { PositionText } from '../features/keywords/PositionText';
import { rankingCsv, rankingCsvName } from '../features/keywords/rankingCsv';
import { RankingChart } from '../features/keywords/RankingChart';
import { describeChange, historyStats } from '../features/keywords/rankStats';
import { UpdateList } from '../features/keywords/UpdateList';
import { WatchedPage } from '../features/keywords/WatchedPage';
import { downloadCsv } from '../lib/csv';
import { formatDate, formatDateTime, localDayRange } from '../lib/format';
import { useDocumentTitle } from '../lib/useDocumentTitle';

export function KeywordDetailPage() {
  useDocumentTitle('Ranking history');
  const { id = '' } = useParams();
  // The date range lives in the URL (?from=YYYY-MM-DD&to=YYYY-MM-DD, local days), so it can
  // be bookmarked; it's converted to ISO date-times with a timezone for the API.
  const [params, setParams] = useSearchParams();
  const fromDay = params.get('from') ?? '';
  const toDay = params.get('to') ?? '';
  const [draftFrom, setDraftFrom] = useState(fromDay);
  const [draftTo, setDraftTo] = useState(toDay);
  const [rangeError, setRangeError] = useState<string | null>(null);
  // Kept here, not in the chart, which unmounts while another date range loads.
  const [showUpdates, setShowUpdates] = useState(true);

  const keywords = useQuery({ queryKey: queryKeys.keywords, queryFn: keywordsApi.list });
  const range = localDayRange(fromDay, toDay);
  const rankings = useQuery({
    queryKey: queryKeys.rankings(id, range.from, range.to),
    queryFn: () => keywordsApi.rankings(id, range),
  });
  const keyword = keywords.data?.find((k) => k.id === id);
  const markers = updateMarkers(rankings.data ?? []);
  const changes = useQuery({
    queryKey: queryKeys.changes(id),
    queryFn: () => keywordsApi.changes(id),
    enabled: Boolean(keyword?.pageUrl),
  });
  const edits = changeMarkers(changes.data?.items ?? [], rankings.data ?? []);

  function applyRange(event: FormEvent) {
    event.preventDefault();
    if (draftFrom && draftTo && draftFrom > draftTo) {
      setRangeError('The start date must not be after the end date.');
      return;
    }
    setRangeError(null);
    const next: Record<string, string> = {};
    if (draftFrom) next.from = draftFrom;
    if (draftTo) next.to = draftTo;
    setParams(next);
  }

  /** A period is a shortcut for a start date with no end, so the date fields show it too. */
  function choosePeriod(period: Period) {
    const from = periodStartDay(period);
    setDraftFrom(from);
    setDraftTo('');
    setRangeError(null);
    setParams({ from });
  }
  const activePeriod = toDay ? null : (PERIODS.find((p) => periodStartDay(p) === fromDay) ?? null);

  function clearRange() {
    setDraftFrom('');
    setDraftTo('');
    setRangeError(null);
    setParams({});
  }

  return (
    <>
      <p>
        <Link to="/keywords">← All keywords</Link>
      </p>
      <h1>{keyword ? `Ranking history: “${keyword.term}”` : 'Ranking history'}</h1>
      {keyword && (
        <p className="muted">
          {keyword.targetDomain} · {countryName(keyword.country)} · Last check:{' '}
          <PositionText keyword={keyword} /> ({formatDateTime(keyword.lastCheckedAt)}) · Next check:{' '}
          {formatDateTime(keyword.nextCheckAt)}
        </p>
      )}
      {keyword && (
        // The section is below the list of checks, which can be hundreds of rows long.
        <p>
          <a href="#why-above">Why are they above me?</a>
        </p>
      )}

      <PeriodPicker value={activePeriod} onChange={choosePeriod} />
      <form onSubmit={applyRange} className="filter-bar" aria-label="Date range">
        <Field
          label="From"
          type="date"
          value={draftFrom}
          max={draftTo || undefined}
          onChange={(e) => setDraftFrom(e.target.value)}
        />
        <Field
          label="To"
          type="date"
          value={draftTo}
          min={draftFrom || undefined}
          onChange={(e) => setDraftTo(e.target.value)}
        />
        <button type="submit" className="btn">
          Apply
        </button>
        {(fromDay || toDay) && (
          <button type="button" className="btn btn--ghost" onClick={clearRange}>
            Show all
          </button>
        )}
      </form>
      <FormError error={rangeError} />

      {rankings.isPending ? (
        <LoadingState label="Loading ranking history…" />
      ) : rankings.isError ? (
        <ErrorState error={rankings.error} onRetry={() => void rankings.refetch()} />
      ) : rankings.data.length === 0 ? (
        <EmptyState title={fromDay || toDay ? 'No checks in this date range' : 'No checks yet'}>
          <p>The first check runs right after a keyword is added, then on a fixed schedule.</p>
        </EmptyState>
      ) : (
        <>
          <HistoryTiles snapshots={rankings.data} />
          <section className="card" aria-labelledby="history-heading">
            <div className="card__header">
              <h2 id="history-heading">Position over time</h2>
              {keyword && (
                <button
                  type="button"
                  className="btn btn--small"
                  onClick={() =>
                    downloadCsv(
                      rankingCsvName(keyword.term, rankings.data),
                      rankingCsv(keyword, rankings.data),
                    )
                  }
                >
                  Download CSV
                </button>
              )}
            </div>
            <RankingChart
              snapshots={rankings.data}
              updates={showUpdates ? markers : []}
              changes={edits}
            />
            {changes.isError && (
              <FormError error="The changes to the watched page couldn’t be loaded." />
            )}
            <ChangeMarkerList markers={edits}>
              <p>
                <Link to="/changes">See what changed</Link>
              </p>
            </ChangeMarkerList>
            <UpdateList markers={markers} shown={showUpdates} onShownChange={setShowUpdates} />
            <div className="table-wrap">
              <table>
                <caption>Every check, newest first</caption>
                <thead>
                  <tr>
                    <th scope="col">Checked</th>
                    <th scope="col">Position</th>
                    <th scope="col">Ranking page</th>
                  </tr>
                </thead>
                <tbody>
                  {rankings.data.map((s) => (
                    <tr key={s.checkedAt}>
                      <td>{formatDateTime(s.checkedAt)}</td>
                      <td>{s.position ?? 'Not in top 10'}</td>
                      <td className="url">{s.url ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
      {keyword && <WhyAbove keyword={keyword} />}
      {keyword && (
        <WatchedPage
          keyword={keyword}
          rankingUrl={rankings.data?.find((s) => s.url !== null)?.url ?? null}
        />
      )}
    </>
  );
}

/** Summarizes the checks shown below, so the tiles follow the chosen date range. */
function HistoryTiles({ snapshots }: { snapshots: RankingSnapshot[] }) {
  const stats = historyStats(snapshots);
  if (!stats) return null;
  const change = stats.change && describeChange(stats.change);
  return (
    <StatTiles label="Ranking summary">
      <StatTile
        label="Latest position"
        value={stats.latest ?? 'Not in top 10'}
        note={formatDateTime(snapshots[0]?.checkedAt)}
      />
      <StatTile label="Best position" value={stats.best ?? '—'} note="Lower is better" />
      <StatTile
        label="Average position"
        value={stats.average === null ? '—' : stats.average.toFixed(1)}
        note={`${stats.rankedChecks} of ${stats.checks} checks in the top 10`}
      />
      <StatTile
        label="Change"
        value={change?.text ?? '—'}
        tone={change?.tone}
        note={change ? `Since ${formatDate(stats.since)}` : 'Needs at least two checks'}
      />
    </StatTiles>
  );
}
