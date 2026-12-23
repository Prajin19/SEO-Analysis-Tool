import type { ScanSummary } from '@seo/shared';
import { Link } from 'react-router';
import { formatDateTime } from '../../lib/format';

/** Scans as a list of links: URL, outcome and time. */
export function ScanList({ scans }: { scans: ScanSummary[] }) {
  return (
    <ul className="item-list">
      {scans.map((scan) => (
        <li key={scan.id} className="item">
          <Link to={`/scans/${scan.id}`} className="item__title url">
            {scan.url}
          </Link>
          <span className="item__meta">
            <ScanOutcome scan={scan} /> · {formatDateTime(scan.createdAt)}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function ScanOutcome({ scan }: { scan: Pick<ScanSummary, 'scanStatus'> }) {
  switch (scan.scanStatus) {
    case 'completed':
      return <span className="tag tag--ok">Completed</span>;
    case 'failed':
      return <span className="tag tag--bad">Failed</span>;
    default:
      return <span className="tag">Running</span>;
  }
}
