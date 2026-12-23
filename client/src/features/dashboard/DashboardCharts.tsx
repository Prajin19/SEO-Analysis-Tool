import type { ScanTrendPoint } from '@seo/shared';
import type { KeywordHistory } from '../keywords/useKeywordHistories';
import { KeywordTrendPanel } from './KeywordTrendPanel';
import { LoadTimePanel } from './LoadTimePanel';
import { RelationsPanel } from './RelationsPanel';
import { ScoreTrendPanel } from './ScoreTrendPanel';
import { SectionHealthPanel } from './SectionHealthPanel';
import { WinnersPanel } from './WinnersPanel';

/**
 * Every dashboard chart. Loaded on demand (see DashboardPage), because the chart library is most
 * of the bundle: the headline numbers don't wait for it.
 */
export function DashboardCharts({
  points,
  allSites,
  histories,
}: {
  points: ScanTrendPoint[];
  allSites: string[];
  histories: KeywordHistory[];
}) {
  const scanned = points.length > 0;
  return (
    <div className="dashboard">
      {scanned && <ScoreTrendPanel points={points} allSites={allSites} />}
      {histories.length > 0 && <KeywordTrendPanel histories={histories} />}
      {histories.length > 0 && <WinnersPanel histories={histories} />}
      {scanned && <SectionHealthPanel points={points} />}
      {scanned && <LoadTimePanel points={points} />}
      {scanned && <RelationsPanel points={points} />}
    </div>
  );
}
