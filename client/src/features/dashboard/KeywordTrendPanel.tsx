import { useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatDateTime, formatShortDay } from '../../lib/format';
import { updateMarkers } from '../keywords/algorithmUpdates';
import type { KeywordHistory } from '../keywords/useKeywordHistories';
import { UpdateList } from '../keywords/UpdateList';
import { ChartLegend, Panel, Plot } from './ChartPanel';
import { AXIS_TICK, GRID, seriesStyle, timeDomain, TOOLTIP_TEXT } from './series';

/** Where checks outside the top 10 are drawn: in their own row, never as a made-up position. */
const NOT_RANKED_ROW = 11;

export interface SlotRow {
  time: number;
  /** Position by keyword id; null when the domain wasn't in the top 10. */
  positions: Record<string, number | null>;
}

/**
 * One row per check slot, oldest first. Slots rather than exact times, because the keywords of one
 * run are checked seconds apart and would otherwise never share a row (or a tooltip).
 */
export function slotRows(histories: KeywordHistory[]): SlotRow[] {
  const rows = new Map<number, SlotRow>();
  for (const { keyword, snapshots } of histories) {
    for (const { slotStart, position } of snapshots) {
      const time = Date.parse(slotStart);
      const row = rows.get(time) ?? { time, positions: {} };
      row.positions[keyword.id] = position;
      rows.set(time, row);
    }
  }
  return [...rows.values()].sort((a, b) => a.time - b.time);
}

const inWords = (position: number | null | undefined) =>
  position == null ? 'not in the top 10' : `position ${position}`;

export function keywordTrendSummary(histories: KeywordHistory[]): string {
  const parts = histories.map(({ keyword, snapshots }) => {
    const latest = inWords(snapshots[0]?.position);
    return snapshots.length < 2
      ? `${keyword.term} ${latest}`
      : `${keyword.term} from ${inWords(snapshots.at(-1)?.position)} to ${latest}`;
  });
  return `Google positions: ${parts.join('; ')}.`;
}

/** Every keyword's position on one chart, position 1 at the top, with Google's updates marked. */
export function KeywordTrendPanel({ histories }: { histories: KeywordHistory[] }) {
  const [showUpdates, setShowUpdates] = useState(true);
  const checked = histories.filter((h) => h.snapshots.length > 0);
  const rows = slotRows(checked);
  const markers = updateMarkers(
    checked.flatMap((h) => h.snapshots.map((s) => ({ ...s, checkedAt: s.slotStart }))),
  );
  const shown = showUpdates ? markers : [];

  if (rows.length === 0) {
    return (
      <Panel title="Keyword positions" wide>
        <p className="muted">No ranking checks in this period.</p>
      </Panel>
    );
  }
  return (
    <Panel title="Keyword positions" wide>
      <ChartLegend
        items={checked.map(({ keyword, series }) => ({
          label: `${keyword.term} (${keyword.targetDomain}, ${keyword.country.toUpperCase()})`,
          color: seriesStyle(series).color,
          line: { dash: seriesStyle(series).dash },
        }))}
      />
      <Plot summary={keywordTrendSummary(checked)} height={300}>
        <LineChart data={rows} margin={{ top: 25, right: 20, bottom: 5, left: 0 }}>
          <CartesianGrid {...GRID} vertical={false} />
          {shown.map((update) => (
            <ReferenceArea
              key={update.name}
              x1={update.from}
              x2={update.to}
              fill="var(--neutral)"
              fillOpacity={0.18}
            />
          ))}
          {shown.map((update) => (
            <ReferenceLine
              key={update.name}
              x={update.from}
              stroke="var(--muted)"
              strokeDasharray="4 3"
              label={{ value: update.number, position: 'top', fill: 'var(--text)' }}
            />
          ))}
          <XAxis
            dataKey="time"
            type="number"
            scale="time"
            domain={timeDomain(rows.map((r) => r.time))}
            ticks={rows.length === 1 ? [rows[0]!.time] : undefined}
            tick={AXIS_TICK}
            tickFormatter={formatShortDay}
          />
          <YAxis
            reversed
            domain={[1, 11.6]}
            ticks={[1, 3, 5, 7, 10, NOT_RANKED_ROW]}
            interval={0}
            tick={AXIS_TICK}
            width={95}
            tickFormatter={(v: number) => (v === NOT_RANKED_ROW ? 'Not in top 10' : String(v))}
          />
          <Tooltip
            itemStyle={TOOLTIP_TEXT}
            labelFormatter={(t) => `Check due ${formatDateTime(new Date(Number(t)).toISOString())}`}
            formatter={(value, name) => [
              value === NOT_RANKED_ROW ? 'Not in top 10' : `Position ${String(value)}`,
              name,
            ]}
          />
          {checked.map(({ keyword, series }) => (
            <Line
              key={keyword.id}
              name={keyword.term}
              dataKey={(row: SlotRow) => row.positions[keyword.id]}
              stroke={seriesStyle(series).color}
              strokeWidth={2}
              strokeDasharray={seriesStyle(series).dash}
              dot={
                rows.length <= 31
                  ? { r: 3, fill: seriesStyle(series).color, strokeWidth: 0 }
                  : false
              }
              isAnimationActive={false}
            />
          ))}
          {checked.map(({ keyword, series }) => (
            <Line
              key={`${keyword.id}-out`}
              name={keyword.term}
              dataKey={(row: SlotRow) =>
                row.positions[keyword.id] === null ? NOT_RANKED_ROW : undefined
              }
              stroke={seriesStyle(series).color}
              strokeWidth={0}
              dot={{ symbol: 'cross', r: 5, fill: seriesStyle(series).color }}
              activeDot={false}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </Plot>
      <p className="muted chart-note">
        Position 1 is the top result. A gap in a line, with a mark in the bottom row, is a check
        where the domain wasn’t in the top 10.
      </p>
      <UpdateList markers={markers} shown={showUpdates} onShownChange={setShowUpdates} />
    </Panel>
  );
}
