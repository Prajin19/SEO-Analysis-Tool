import { scoreScan, type ScanSummary } from '@seo/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { queryKeys, scansApi } from '../../api/endpoints';
import { StatTile } from '../../components/StatTile';
import { BAND } from './scoreBand';

const LABEL = 'Latest scan score';

/**
 * The score of the newest completed scan in `scans` (newest first). The list has no results, so
 * this loads that one scan and scores it with the same shared function as the scan page. It uses
 * the scan page's cache key, so opening the scan afterwards shows it at once.
 */
export function LatestScoreTile({ scans }: { scans: ScanSummary[] }) {
  const latest = scans.find((scan) => scan.scanStatus === 'completed');
  const id = latest?.id ?? '';
  const scan = useQuery({
    queryKey: queryKeys.scan(id),
    queryFn: () => scansApi.get(id),
    enabled: latest !== undefined,
  });

  if (!latest) return <StatTile label={LABEL} value="—" note="No recent completed scan" />;
  if (scan.isPending) return <StatTile label={LABEL} value="…" note="Loading" />;
  if (!scan.data?.result) return <StatTile label={LABEL} value="—" note="Couldn’t load the scan" />;

  const score = scoreScan(scan.data.result);
  return (
    <StatTile
      label={LABEL}
      value={score.total}
      note={
        <>
          of 100, {BAND[score.band].label.toLowerCase()} ·{' '}
          <Link to={`/scans/${id}`}>{latest.hostname}</Link>
        </>
      }
    />
  );
}
