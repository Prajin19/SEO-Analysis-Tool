import { MAX_KEYWORDS_PER_USER, type Keyword } from '@seo/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { keywordsApi, queryKeys, scansApi } from '../api/endpoints';
import { EmptyState, ErrorState, LoadingState } from '../components/States';
import { StatTile, StatTiles } from '../components/StatTile';
import { KeywordSummaryList } from '../features/keywords/KeywordSummaryList';
import { keywordStats } from '../features/keywords/rankStats';
import { LatestScoreTile } from '../features/scan/LatestScoreTile';
import { ScanList } from '../features/scan/ScanList';
import { keywordRefetchInterval } from '../features/keywords/keywordPolling';
import { useDocumentTitle } from '../lib/useDocumentTitle';

const RECENT = 5;

export function DashboardPage() {
  useDocumentTitle('Dashboard');
  const scans = useQuery({
    queryKey: [...queryKeys.scans(), 'recent'],
    queryFn: () => scansApi.list({ limit: RECENT }),
  });
  const keywords = useQuery({
    queryKey: queryKeys.keywords,
    queryFn: keywordsApi.list,
    refetchInterval: (query) => keywordRefetchInterval(query.state.data),
  });

  return (
    <>
      <div className="page-header">
        <h1>Dashboard</h1>
        <Link to="/scans/new" className="btn btn--primary">
          New scan
        </Link>
      </div>
      <StatTiles label="Summary">
        {scans.data ? (
          <LatestScoreTile scans={scans.data.items} />
        ) : (
          <StatTile label="Latest scan score" {...placeholder(scans.isError)} />
        )}
        <KeywordTiles keywords={keywords.data} failed={keywords.isError} />
      </StatTiles>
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

/** A tile whose data isn't there. The sections below show the error itself, with a retry. */
function placeholder(failed: boolean) {
  return failed ? { value: '—', note: 'Couldn’t load' } : { value: '…', note: 'Loading' };
}

function KeywordTiles({ keywords, failed }: { keywords?: Keyword[]; failed: boolean }) {
  if (!keywords) {
    return (
      <>
        <StatTile label="Keywords tracked" {...placeholder(failed)} />
        <StatTile label="In the top 10" {...placeholder(failed)} />
        <StatTile label="Average position" {...placeholder(failed)} />
      </>
    );
  }
  const { checked, inTop10, average } = keywordStats(keywords);
  return (
    <>
      <StatTile
        label="Keywords tracked"
        value={keywords.length}
        note={`of ${MAX_KEYWORDS_PER_USER} allowed`}
      />
      <StatTile
        label="In the top 10"
        value={checked === 0 ? '—' : inTop10}
        note={checked === 0 ? 'No checks yet' : `of ${checked} checked`}
      />
      <StatTile
        label="Average position"
        value={average === null ? '—' : average.toFixed(1)}
        note={average === null ? 'Nothing in the top 10' : 'Top 10 keywords only'}
      />
    </>
  );
}
