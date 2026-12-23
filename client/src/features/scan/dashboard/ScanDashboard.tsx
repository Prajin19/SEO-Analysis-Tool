import { fixList, scoreChecks, type ScanChecks, type ScanResult } from '@seo/shared';
import { FixList } from './FixList';
import { FetchTimingPanel, HeadingsPanel, ImagesPanel, LinksPanel, Panel } from './MetricPanels';
import { ScoreGauge } from './ScoreGauge';
import { SectionScoreChart } from './SectionScoreChart';

/**
 * The analytics view of one completed scan: the score, what to fix first, then one panel per
 * measurement area. Everything here is derived in the browser from the stored scan result and
 * the shared checks, so it needs no extra API call, and old scans get a dashboard too.
 *
 * Loaded on demand (React.lazy in ScanDetailPage) because the section chart uses Recharts.
 */
export function ScanDashboard({ result, checks }: { result: ScanResult; checks: ScanChecks }) {
  const score = scoreChecks(checks);
  const fixes = fixList(checks);
  return (
    <div className="dashboard">
      <div className="dashboard__overview">
        <Panel id="score" title="SEO score">
          <ScoreGauge score={score} />
        </Panel>
        <Panel id="sections" title="Score by section">
          <SectionScoreChart score={score} />
        </Panel>
      </div>

      <Panel id="fixes" title={`What to fix first (${fixes.length})`} wide>
        <FixList items={fixes} />
      </Panel>

      <LinksPanel links={result.links} checks={result.linkChecks} />
      <ImagesPanel images={result.images} />
      <HeadingsPanel headings={result.headings} />
      <FetchTimingPanel perf={result.fetchPerf} />
    </div>
  );
}
