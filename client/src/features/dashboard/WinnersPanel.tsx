import {
  Bar,
  BarChart,
  CartesianGrid,
  Rectangle,
  ReferenceLine,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { BarShapeProps } from 'recharts';
import { Link } from 'react-router';
import { formatDate } from '../../lib/format';
import { compareChanges, describeChange, historyStats } from '../keywords/rankStats';
import type { KeywordHistory } from '../keywords/useKeywordHistories';
import { Panel, Plot } from './ChartPanel';
import { AXIS_TICK, GRID, TOOLTIP_TEXT } from './series';

/** Biggest gain first; keywords with fewer than two checks have no change and are left out. */
export function rankedChanges(histories: KeywordHistory[]) {
  return histories
    .flatMap(({ keyword, snapshots }) => {
      const stats = historyStats(snapshots);
      return stats?.change ? [{ keyword, change: stats.change, since: stats.since }] : [];
    })
    .sort((a, b) => compareChanges(a.change, b.change, 'descending'));
}

/**
 * Places gained or lost over the period. Entering or leaving the top 10 has no known number of
 * places, so it is named in the list but gets no bar.
 */
export function WinnersPanel({ histories }: { histories: KeywordHistory[] }) {
  const changes = rankedChanges(histories);
  const bars = changes.flatMap(({ keyword, change }) =>
    change.kind === 'moved' ? [{ id: keyword.id, term: keyword.term, places: change.places }] : [],
  );
  const terms = new Map(bars.map((b) => [b.id, b.term]));
  // An even reach, so the axis gets evenly spaced whole numbers on both sides of 0.
  const half = Math.ceil(Math.max(2, ...bars.map((b) => Math.abs(b.places))) / 2);
  const ticks = [-2 * half, -half, 0, half, 2 * half];

  return (
    <Panel title="Winners and losers">
      {changes.length === 0 ? (
        <p className="muted">Needs at least two checks of a keyword in this period.</p>
      ) : (
        <>
          {bars.length > 0 && (
            <Plot
              summary={`Places gained or lost: ${bars.map((b) => `${b.term} ${describeChange({ kind: 'moved', places: b.places }).text.toLowerCase()}`).join('; ')}.`}
              height={60 + bars.length * 44}
            >
              <BarChart data={bars} layout="vertical" margin={{ top: 5, right: 15, left: 0 }}>
                <CartesianGrid {...GRID} horizontal={false} />
                <XAxis
                  type="number"
                  domain={[-2 * half, 2 * half]}
                  ticks={ticks}
                  tick={AXIS_TICK}
                  tickFormatter={(v: number) => (v > 0 ? `+${v}` : String(v).replace('-', '−'))}
                />
                <YAxis
                  type="category"
                  dataKey="id"
                  width={110}
                  tick={AXIS_TICK}
                  tickFormatter={(id: string) => shorten(terms.get(id) ?? '')}
                />
                <Tooltip
                  itemStyle={TOOLTIP_TEXT}
                  cursor={{ fill: 'var(--border)', fillOpacity: 0.4 }}
                  labelFormatter={(id) => terms.get(String(id))}
                  formatter={(value) => [
                    describeChange({ kind: 'moved', places: Number(value) }).text,
                    'Change',
                  ]}
                />
                <ReferenceLine x={0} stroke="var(--muted)" />
                <Bar
                  dataKey="places"
                  maxBarSize={22}
                  isAnimationActive={false}
                  shape={(props: BarShapeProps) => (
                    <Rectangle
                      {...props}
                      fill={
                        (props.payload as { places: number }).places < 0
                          ? 'var(--fail)'
                          : 'var(--pass)'
                      }
                    />
                  )}
                />
              </BarChart>
            </Plot>
          )}
          <ul className="change-list">
            {changes.map(({ keyword, change, since }) => {
              const { text, tone } = describeChange(change);
              return (
                <li key={keyword.id}>
                  <Link to={`/keywords/${keyword.id}`}>{keyword.term}</Link>{' '}
                  <span className={tone ? `change change--${tone}` : 'change'}>{text}</span>{' '}
                  <span className="muted">since {formatDate(since)}</span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Panel>
  );
}

function shorten(term: string): string {
  return term.length > 16 ? `${term.slice(0, 15)}…` : term;
}
