import type { Keyword, ScanTrendPoint } from '@seo/shared';
import { StatTile, StatTiles } from '../../components/StatTile';
import { formatMs } from '../../lib/format';
import { keywordStats } from '../keywords/rankStats';
import { measure, sectionHealth, type Measure } from './trendStats';

/** What a tile shows while its data is missing. The sections below show the error, with a retry. */
export type Loaded<T> = { data: T } | { data: undefined; failed: boolean };

const pages = (n: number) => `${n} ${n === 1 ? 'page' : 'pages'}`;

/** "Up 9 since the first scan": the direction is in words, never only in the colour. */
function changeNote({ change, pages: n }: Measure, format: (value: number) => string): string {
  if (change === null) return `Latest scan of ${pages(n)}`;
  if (change === 0) return 'No change over this period';
  return `${change > 0 ? 'Up' : 'Down'} ${format(Math.abs(change))} over this period`;
}

export function DashboardTiles({
  points,
  keywords,
}: {
  points: Loaded<ScanTrendPoint[]>;
  keywords: Loaded<Keyword[]>;
}) {
  return (
    <StatTiles label="Summary">
      <ScanTiles points={points} />
      <KeywordTile keywords={keywords} />
    </StatTiles>
  );
}

function missing(failed: boolean) {
  return failed ? { value: '—', note: 'Couldn’t load' } : { value: '…', note: 'Loading' };
}

function ScanTiles({ points }: { points: Loaded<ScanTrendPoint[]> }) {
  const labels = ['Average score', 'Open problems', 'Server response'] as const;
  if (!points.data) {
    const state = missing(points.failed);
    return labels.map((label) => <StatTile key={label} label={label} {...state} />);
  }
  const score = measure(points.data, (p) => p.score);
  const response = measure(points.data, (p) => p.ttfbMs);
  if (!score || !response) {
    return labels.map((label) => (
      <StatTile key={label} label={label} value="—" note="No scans in this period" />
    ));
  }
  const health = sectionHealth(points.data);
  const fails = health.reduce((sum, s) => sum + s.fail, 0);
  const warnings = health.reduce((sum, s) => sum + s.warn, 0);
  return (
    <>
      <StatTile
        label={labels[0]}
        value={
          <>
            {score.value} <small>of 100</small>
          </>
        }
        note={changeNote(score, String)}
      />
      <StatTile
        label={labels[1]}
        value={fails + warnings}
        note={`${fails} failed, ${warnings} ${warnings === 1 ? 'warning' : 'warnings'} on ${pages(score.pages)}`}
      />
      <StatTile
        label={labels[2]}
        value={formatMs(response.value)}
        note={changeNote(response, formatMs)}
      />
    </>
  );
}

function KeywordTile({ keywords }: { keywords: Loaded<Keyword[]> }) {
  const label = 'Keywords in the top 10';
  if (!keywords.data) return <StatTile label={label} {...missing(keywords.failed)} />;
  const { checked, inTop10, average } = keywordStats(keywords.data);
  if (checked === 0) return <StatTile label={label} value="—" note="No checks yet" />;
  return (
    <StatTile
      label={label}
      value={
        <>
          {inTop10} <small>of {checked}</small>
        </>
      }
      note={average === null ? 'None at the last check' : `Average position ${average.toFixed(1)}`}
    />
  );
}
