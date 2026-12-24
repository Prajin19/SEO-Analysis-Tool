import { VERDICT_RULES, type ComparedDays, type RankingSnapshot } from '@seo/shared';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatDate, formatDateTime } from '../../lib/format';
import type { ChangeMarker } from '../changes/changeMarkers';
import type { UpdateMarker } from './algorithmUpdates';

/**
 * Position over time. Lower is better, so the Y axis is reversed (1 at the top). A check where
 * the domain wasn't in the top 10 (`position: null`) is never drawn as 0: the line has a gap
 * there, and a marker sits in a separate "Not in top 10" band below position 10.
 *
 * Google updates are shaded over their rollout and numbered; UpdateList is the key. Their names
 * aren't drawn on the chart, where updates a few days apart would cover each other. Changes to the
 * watched page are solid lines with a letter, one row above the numbers; ChangeMarkerList is the key.
 *
 * With `compared`, the chart shows one verdict instead: the days before and after a change, and
 * between them, shaded, the days that weren't counted.
 */

const NOT_RANKED_ROW = 11;
/** The axis ends a little below that row, so its label and crosses stay clear of the dates. */
const AXIS_END = 11.6;
/** 12px keeps axis labels on one line, also on a phone. */
const AXIS_TICK = { fontSize: 12 };

/** Room above the plot for a row of labels, and for a second one. */
const LABEL_ROW = 25;
const SECOND_ROW = 18;

const DOT_RADIUS = 4;
/** Least average distance between checks, in px, at which dots don't run into each other. */
const MIN_DOT_SPACING = 12;

export interface ChartPoint {
  time: number;
  position: number | null;
  notRanked: number | null;
}

/** Oldest first, as a chart reads left to right. */
export function toChartPoints(snapshots: RankingSnapshot[]): ChartPoint[] {
  return [...snapshots]
    .sort((a, b) => Date.parse(a.checkedAt) - Date.parse(b.checkedAt))
    .map((s) => ({
      time: Date.parse(s.checkedAt),
      position: s.position,
      notRanked: s.position === null ? NOT_RANKED_ROW : null,
    }));
}

interface DotPosition {
  x?: number | null;
  value?: unknown;
}

/**
 * Whether to draw the dot of one check. When checks are too close together the dots would hide
 * the line, so only the line is drawn, except for a check with no ranked neighbour: it has no line
 * at all, and would disappear without its dot. (Hovering still shows every check.)
 */
export function shouldDrawDot(points: readonly DotPosition[], index: number): boolean {
  const ranked = (i: number) => typeof points[i]?.value === 'number';
  if (!ranked(index)) return false;
  if (!ranked(index - 1) && !ranked(index + 1)) return true;
  const width = (points.at(-1)?.x ?? 0) - (points[0]?.x ?? 0);
  return width / (points.length - 1) >= MIN_DOT_SPACING;
}

/** A one-sentence description of the chart, for screen readers. Expects newest first. */
export function chartSummary(snapshots: RankingSnapshot[]): string {
  const ranked = snapshots.flatMap((s) => (s.position === null ? [] : [s.position]));
  const newest = snapshots[0];
  const latest =
    newest === undefined
      ? 'no checks'
      : newest.position === null
        ? 'not in the top 10'
        : `position ${newest.position}`;
  const best = ranked.length > 0 ? `best position ${Math.min(...ranked)}` : 'never in the top 10';
  const checks = `${snapshots.length} check${snapshots.length === 1 ? '' : 's'}`;
  return `Ranking position over ${checks}: latest ${latest}, ${best}.`;
}

export function RankingChart({
  snapshots,
  updates = [],
  changes = [],
  compared,
}: {
  snapshots: RankingSnapshot[];
  updates?: UpdateMarker[];
  changes?: ChangeMarker[];
  compared?: ComparedDays;
}) {
  const points = toChartPoints(snapshots);
  // Recharts leaves out areas that reach past the first or last check, so cut them to fit.
  const [first, last] = [points[0]?.time ?? 0, points.at(-1)?.time ?? 0];
  const within = (time: string) => Math.min(last, Math.max(first, Date.parse(time)));
  const top = LABEL_ROW + (changes.length > 0 ? SECOND_ROW : 0);
  return (
    <figure className="chart">
      <div className="chart__plot" role="img" aria-label={chartSummary(snapshots)}>
        <ResponsiveContainer width="100%" height={300}>
          <LineChart data={points} margin={{ top, right: 20, bottom: 10, left: 0 }}>
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
            {updates.map((update) => (
              <ReferenceArea
                key={update.name}
                x1={update.from}
                x2={update.to}
                fill="var(--neutral)"
                fillOpacity={0.18}
              />
            ))}
            {updates.map((update) => (
              <ReferenceLine
                key={update.name}
                x={update.from}
                stroke="var(--muted)"
                strokeDasharray="4 3"
                label={{ value: update.number, position: 'top', fill: 'var(--text)' }}
              />
            ))}
            {changes.map(({ letter, time }) => (
              <ReferenceLine
                key={letter}
                x={time}
                stroke="var(--chart-1)"
                strokeWidth={2}
                label={{
                  value: letter,
                  position: 'top',
                  offset: SECOND_ROW + 5,
                  fill: 'var(--text)',
                  fontWeight: 600,
                }}
              />
            ))}
            {compared && (
              <ReferenceArea
                x1={within(compared.before.from)}
                x2={within(compared.before.to)}
                fill="none"
                label={{ value: 'Before', position: 'top', fill: 'var(--text)' }}
              />
            )}
            {compared && (
              <ReferenceArea
                x1={within(compared.before.to)}
                x2={within(compared.after.from)}
                fill="var(--neutral)"
                fillOpacity={0.18}
              />
            )}
            {compared && (
              <ReferenceArea
                x1={within(compared.after.from)}
                x2={within(compared.after.to)}
                fill="none"
                label={{ value: 'After', position: 'top', fill: 'var(--text)' }}
              />
            )}
            <XAxis
              dataKey="time"
              type="number"
              scale="time"
              domain={['dataMin', 'dataMax']}
              tick={AXIS_TICK}
              tickFormatter={(t: number) => formatDate(new Date(t).toISOString())}
            />
            <YAxis
              reversed
              domain={[1, AXIS_END]}
              ticks={[1, 3, 5, 7, 10, NOT_RANKED_ROW]}
              allowDecimals={false}
              interval={0}
              tick={AXIS_TICK}
              width={95}
              tickFormatter={(v: number) => (v === NOT_RANKED_ROW ? 'Not in top 10' : String(v))}
            />
            <Tooltip
              labelFormatter={(t) => formatDateTime(new Date(Number(t)).toISOString())}
              formatter={(value, name) =>
                name === 'notRanked' ? ['Not in top 10', 'Position'] : [value, 'Position']
              }
            />
            <Line
              type="monotone"
              dataKey="position"
              stroke="var(--primary)"
              strokeWidth={2}
              connectNulls={false}
              dot={({ cx, cy, index, points }) =>
                shouldDrawDot(points, index) ? (
                  <circle
                    key={index}
                    className="ranking-dot"
                    cx={cx}
                    cy={cy}
                    r={DOT_RADIUS}
                    fill="var(--field)"
                    stroke="var(--primary)"
                    strokeWidth={2}
                  />
                ) : null
              }
              isAnimationActive={false}
            />
            {/* Crosses only, no line. Not a Scatter: that adds the raw timestamp to the tooltip. */}
            <Line
              dataKey="notRanked"
              stroke="var(--fail)"
              strokeWidth={0}
              dot={{ symbol: 'cross', r: 5, fill: 'var(--fail)' }}
              activeDot={false}
              isAnimationActive={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <figcaption className="muted">
        Position 1 is the top result. Gaps in the line, and crosses at the bottom, mark checks where
        the domain wasn’t in the top 10.
        {compared &&
          ` The shaded days aren’t counted: the edit, and the ${VERDICT_RULES.settlingDays} days after it.`}
      </figcaption>
    </figure>
  );
}
