import type { ScanTrendPoint } from '@seo/shared';
import { CartesianGrid, Scatter, ScatterChart, Tooltip, XAxis, YAxis } from 'recharts';
import { formatDate } from '../../lib/format';
import { Panel, Plot, TipBox } from './ChartPanel';
import { AXIS_TICK, GRID } from './series';
import { correlation, describeCorrelation } from './trendStats';

const METRICS = {
  score: { label: 'SEO score', read: (p: ScanTrendPoint) => p.score },
  ttfb: { label: 'Response time (ms)', read: (p: ScanTrendPoint) => p.ttfbMs },
  size: { label: 'Page size (KB)', read: (p: ScanTrendPoint) => Math.round(p.htmlBytes / 1024) },
};
type Metric = keyof typeof METRICS;
const PAIRS: [x: Metric, y: Metric][] = [
  ['ttfb', 'score'],
  ['size', 'score'],
  ['size', 'ttfb'],
];

/** Each pair of measurements as a scatter plot, with how strongly they move together. */
export function RelationsPanel({ points }: { points: ScanTrendPoint[] }) {
  return (
    <Panel title="How measurements relate" wide>
      <div className="grid-3">
        {PAIRS.map(([xKey, yKey]) => (
          <Relation key={`${xKey}-${yKey}`} points={points} xKey={xKey} yKey={yKey} />
        ))}
      </div>
      <p className="muted chart-note">
        Each dot is one scan. r runs from −1 to 1; near 0 means no straight-line link. Moving
        together isn’t proof that one causes the other: a slow response also lowers the score
        itself.
      </p>
    </Panel>
  );
}

function Relation({
  points,
  xKey,
  yKey,
}: {
  points: ScanTrendPoint[];
  xKey: Metric;
  yKey: Metric;
}) {
  const [x, y] = [METRICS[xKey], METRICS[yKey]];
  const data = points.map((p) => ({ point: p, x: x.read(p), y: y.read(p) }));
  const strength = describeCorrelation(correlation(data.map((d) => [d.x, d.y])));
  return (
    <figure className="chart">
      <figcaption>
        <b>
          {y.label.replace(/ \(.*/, '')} and {x.label.replace(/ \(.*/, '').toLowerCase()}
        </b>
        <br />
        <span className="muted">{strength}</span>
      </figcaption>
      <Plot
        summary={`${y.label} against ${x.label}, ${data.length} scans: ${strength}.`}
        height={220}
      >
        <ScatterChart margin={{ top: 10, right: 10, bottom: 20, left: 0 }}>
          <CartesianGrid {...GRID} />
          <XAxis
            type="number"
            dataKey="x"
            domain={[0, 'auto']}
            tick={AXIS_TICK}
            tickCount={4}
            label={{ value: x.label, position: 'insideBottom', offset: -12, fontSize: 12 }}
          />
          <YAxis
            type="number"
            dataKey="y"
            domain={yKey === 'score' ? [0, 100] : [0, 'auto']}
            tick={AXIS_TICK}
            width={42}
          />
          <Tooltip
            content={({ active, payload }) => {
              const hit = payload?.[0]?.payload as (typeof data)[number] | undefined;
              return active && hit ? (
                <TipBox
                  title={hit.point.url}
                  lines={[
                    formatDate(hit.point.completedAt),
                    `${x.label}: ${hit.x}`,
                    `${y.label}: ${hit.y}`,
                  ]}
                />
              ) : null;
            }}
          />
          <Scatter data={data} fill="var(--chart-1)" fillOpacity={0.75} isAnimationActive={false} />
        </ScatterChart>
      </Plot>
    </figure>
  );
}
