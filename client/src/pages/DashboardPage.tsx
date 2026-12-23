import type { Keyword } from '@seo/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { lazy, Suspense } from 'react';
import { Link, useSearchParams } from 'react-router';
import { keywordsApi, queryKeys, scansApi } from '../api/endpoints';
import { EmptyState, ErrorState, LoadingState } from '../components/States';
import { DashboardTiles } from '../features/dashboard/DashboardTiles';
import { keywordIsForSite, siteOf, sitesOf } from '../features/dashboard/trendStats';
import { keywordRefetchInterval } from '../features/keywords/keywordPolling';
import { KeywordSummaryList } from '../features/keywords/KeywordSummaryList';
import { PeriodPicker } from '../features/keywords/PeriodPicker';
import { DEFAULT_PERIOD, parsePeriod, periodStartDay } from '../features/keywords/periods';
import { useKeywordHistories } from '../features/keywords/useKeywordHistories';
import { ScanList } from '../features/scan/ScanList';
import { localDayRange } from '../lib/format';
import { useDocumentTitle } from '../lib/useDocumentTitle';

const RECENT = 5;
const NO_KEYWORDS: Keyword[] = [];

const DashboardCharts = lazy(() =>
  import('../features/dashboard/DashboardCharts').then((m) => ({ default: m.DashboardCharts })),
);

export function DashboardPage() {
  useDocumentTitle('Dashboard');
  // The filters live in the URL (?period=7&site=example.com), like the app's other filters.
  const [params, setParams] = useSearchParams();
  const period = parsePeriod(params.get('period'));
  const fromDay = periodStartDay(period);
  const { from } = localDayRange(fromDay, '');

  const scans = useQuery({
    queryKey: [...queryKeys.scans(), 'recent'],
    queryFn: () => scansApi.list({ limit: RECENT }),
  });
  const trends = useQuery({
    queryKey: [...queryKeys.scans(), 'trends', from],
    queryFn: () => scansApi.trends(from),
    placeholderData: keepPreviousData, // the charts don't vanish while another period loads
  });
  const keywords = useQuery({
    queryKey: queryKeys.keywords,
    queryFn: keywordsApi.list,
    refetchInterval: (query) => keywordRefetchInterval(query.state.data),
  });
  const histories = useKeywordHistories(keywords.data ?? NO_KEYWORDS, fromDay);

  const sites = trends.data ? sitesOf(trends.data.items) : [];
  const site = params.get('site') ?? '';
  const points = trends.data?.items.filter((p) => !site || siteOf(p.hostname) === site);
  const siteKeywords = keywords.data?.filter((k) => !site || keywordIsForSite(k, site));
  const siteHistories = histories.filter(({ keyword }) => siteKeywords?.includes(keyword));

  function setFilter(name: 'period' | 'site', value: string) {
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) next.set(name, value);
        else next.delete(name);
        return next;
      },
      { replace: true },
    );
  }

  return (
    <>
      <div className="page-header">
        <h1>Dashboard</h1>
        <Link to="/scans/new" className="btn btn--primary">
          New scan
        </Link>
      </div>
      <div className="dashboard-filters">
        <PeriodPicker
          value={period}
          onChange={(next) => setFilter('period', next === DEFAULT_PERIOD ? '' : String(next))}
        />
        <div className="field">
          <label htmlFor="site">Site</label>
          <select id="site" value={site} onChange={(e) => setFilter('site', e.target.value)}>
            <option value="">All sites</option>
            {/* A site from the address bar stays selectable when this period has no scan of it. */}
            {(site && !sites.includes(site) ? [site, ...sites] : sites).map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </div>
      </div>
      <DashboardTiles
        points={points ? { data: points } : { data: undefined, failed: trends.isError }}
        keywords={
          siteKeywords ? { data: siteKeywords } : { data: undefined, failed: keywords.isError }
        }
      />
      {trends.isError && <ErrorState error={trends.error} onRetry={() => void trends.refetch()} />}
      {trends.data?.truncated && (
        <p className="muted">
          This period has more scans than the charts can show; they cover the latest{' '}
          {trends.data.items.length}.
        </p>
      )}
      {siteHistories.some((h) => h.status === 'error') && (
        <p className="muted">
          Some ranking histories couldn’t be loaded, so the charts leave them out.
        </p>
      )}
      {trends.isPending || siteHistories.some((h) => h.status === 'loading') ? (
        <LoadingState label="Loading charts…" />
      ) : (
        <Suspense fallback={<LoadingState label="Loading charts…" />}>
          <DashboardCharts
            points={points ?? []}
            allSites={sites}
            histories={siteHistories.filter((h) => h.status === 'ready')}
          />
        </Suspense>
      )}
      <div className="grid-2">
        <section className="card" aria-labelledby="recent-scans">
          <div className="card__header">
            <h2 id="recent-scans">Recent scans</h2>
            <Link to="/scans" className="link-arrow">
              All scans
            </Link>
          </div>
          {scans.isPending ? (
            <LoadingState label="Loading scans…" />
          ) : scans.isError ? (
            <ErrorState error={scans.error} onRetry={() => void scans.refetch()} />
          ) : scans.data.items.length === 0 ? (
            <EmptyState title="No scans yet">
              <Link to="/scans/new" className="link-arrow">
                Scan your first page
              </Link>
            </EmptyState>
          ) : (
            <ScanList scans={scans.data.items} />
          )}
        </section>
        <section className="card" aria-labelledby="tracked-keywords">
          <div className="card__header">
            <h2 id="tracked-keywords">Tracked keywords</h2>
            <Link to="/keywords" className="link-arrow">
              Manage
            </Link>
          </div>
          {keywords.isPending ? (
            <LoadingState label="Loading keywords…" />
          ) : keywords.isError ? (
            <ErrorState error={keywords.error} onRetry={() => void keywords.refetch()} />
          ) : keywords.data.length === 0 ? (
            <EmptyState title="No keywords tracked yet">
              <Link to="/keywords" className="link-arrow">
                Track a keyword
              </Link>
            </EmptyState>
          ) : (
            <KeywordSummaryList keywords={keywords.data} />
          )}
        </section>
      </div>
    </>
  );
}
