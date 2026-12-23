import { evaluateScan, type ReportStatus } from '@seo/shared';
import { useQuery } from '@tanstack/react-query';
import { lazy, Suspense, useMemo } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { queryKeys, scansApi } from '../api/endpoints';
import { ErrorState, LoadingState } from '../components/States';
import { StatusBadge } from '../components/StatusBadge';
import { describeScanError } from '../features/scan/scanErrors';
import { ScanOutcome } from '../features/scan/ScanList';
import { ReportPanel } from '../features/scan/ReportPanel';
import { ScanSections } from '../features/scan/ScanSections';
import { formatDateTime } from '../lib/format';
import { useDocumentTitle } from '../lib/useDocumentTitle';

// The dashboard's section chart uses Recharts, the largest dependency; loading it on demand
// keeps it out of the first download (it shares a chunk with the ranking chart).
const ScanDashboard = lazy(() =>
  import('../features/scan/dashboard/ScanDashboard').then((m) => ({ default: m.ScanDashboard })),
);

type View = 'dashboard' | 'details';

/** How often the page checks for the report while it is pending or generating. */
const REPORT_POLL_MS = 2_000;

function isReportOpen(status: ReportStatus | null | undefined): boolean {
  return status === 'pending' || status === 'generating';
}

/**
 * The view lives in the URL (`?view=details`) rather than in component state, so it survives a
 * reload, can be linked to, and the browser's Back button returns to the previous view.
 */
function ViewSwitch({ view }: { view: View }) {
  const options: { value: View; label: string; search: string }[] = [
    { value: 'dashboard', label: 'Overview', search: '' },
    { value: 'details', label: 'Details', search: '?view=details' },
  ];
  return (
    <nav className="view-switch" aria-label="Scan views">
      {options.map((option) => (
        <Link
          key={option.value}
          to={{ search: option.search }}
          className="view-switch__option"
          aria-current={view === option.value ? 'page' : undefined}
          replace
        >
          {option.label}
        </Link>
      ))}
    </nav>
  );
}

export function ScanDetailPage() {
  useDocumentTitle('Scan result');
  const { id = '' } = useParams();
  const [searchParams] = useSearchParams();
  const view: View = searchParams.get('view') === 'details' ? 'details' : 'dashboard';
  const scan = useQuery({
    queryKey: queryKeys.scan(id),
    queryFn: () => scansApi.get(id),
    // The report is written in the background: poll while it is on its way, then stop.
    refetchInterval: (query) =>
      isReportOpen(query.state.data?.reportStatus) ? REPORT_POLL_MS : false,
  });
  const result = scan.data?.result;
  const checks = useMemo(() => (result ? evaluateScan(result) : null), [result]);

  if (scan.isPending) return <LoadingState label="Loading scan…" />;
  if (scan.isError) {
    return (
      <>
        <h1>Scan result</h1>
        <ErrorState error={scan.error} onRetry={() => void scan.refetch()} />
        <p>
          <Link to="/scans">Back to scan history</Link>
        </p>
      </>
    );
  }

  const data = scan.data;
  const counts = checks
    ? Object.values(checks).reduce(
        (acc, check) => ({ ...acc, [check.status]: acc[check.status] + 1 }),
        { pass: 0, warn: 0, fail: 0 },
      )
    : null;

  return (
    <>
      <h1>Scan result</h1>
      <div className="card scan-summary">
        <p className="url scan-summary__url">{data.url}</p>
        <p className="muted">
          <ScanOutcome scan={data} /> · Scanned {formatDateTime(data.startedAt)}
        </p>
        {counts && (
          <p className="scan-summary__counts">
            <StatusBadge status="pass" /> {counts.pass} <StatusBadge status="warn" /> {counts.warn}{' '}
            <StatusBadge status="fail" /> {counts.fail}
          </p>
        )}
      </div>

      {data.scanStatus === 'failed' && data.scanError && (
        <section className="card state--error" aria-labelledby="scan-failed">
          <h2 id="scan-failed">The scan failed</h2>
          <p>{describeScanError(data.scanError)}</p>
          <p className="muted">
            Error code: <code>{data.scanError.code}</code>
          </p>
          <Link to="/scans/new" className="btn">
            Try another URL
          </Link>
        </section>
      )}

      {data.scanStatus !== 'failed' && !data.result && (
        <p role="status">This scan is still running. Refresh the page in a moment.</p>
      )}

      {data.result && checks && (
        <>
          <ViewSwitch view={view} />
          {view === 'dashboard' ? (
            <Suspense fallback={<LoadingState label="Loading dashboard…" />}>
              <ScanDashboard result={data.result} checks={checks} />
            </Suspense>
          ) : (
            <ScanSections result={data.result} checks={checks} />
          )}
          <ReportPanel reportStatus={data.reportStatus} report={data.report} />
        </>
      )}
    </>
  );
}
