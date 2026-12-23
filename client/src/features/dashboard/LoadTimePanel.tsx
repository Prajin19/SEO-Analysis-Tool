import type { ScanTrendPoint } from '@seo/shared';
import { Bar, BarChart, CartesianGrid, Tooltip, XAxis, YAxis } from 'recharts';
import { formatDateTime, formatMs, formatShortDay } from '../../lib/format';
import { ChartLegend, Panel, Plot, TipBox } from './ChartPanel';
import { AXIS_TICK, GRID } from './series';

/** More bars than this are too thin to read or to point at. */
const MAX_BARS = 24;

const PARTS = [
  { key: 'waiting', label: 'Waiting for the server', color: 'var(--chart-1)' },
  { key: 'downloading', label: 'Downloading the HTML', color: 'var(--chart-2)' },
] as const;

/** How long fetching each scanned page took, split the same way as on the scan page. */
export function LoadTimePanel({ points }: { points: ScanTrendPoint[] }) {
  const rows = points
    .slice(0, MAX_BARS)
    .map((p) => ({
      ...p,
      waiting: p.ttfbMs,
      downloading: Math.max(0, p.totalMs - p.ttfbMs),
    }))
    .reverse();
  const times = new Map(rows.map((r) => [r.id, Date.parse(r.completedAt)]));
  const totals = rows.map((r) => r.totalMs);
  return (
    <Panel title="Page loading time" wide>
      <ChartLegend items={PARTS.map(({ label, color }) => ({ label, color }))} />
      <Plot
        summary={`Loading time of ${rows.length} ${rows.length === 1 ? 'scan' : 'scans'}: latest ${formatMs(totals.at(-1)!)}, fastest ${formatMs(Math.min(...totals))}, slowest ${formatMs(Math.max(...totals))}.`}
      >
        <BarChart data={rows} margin={{ top: 10, right: 20, bottom: 5, left: 0 }}>
          <CartesianGrid {...GRID} vertical={false} />
          <XAxis
            dataKey="id"
            tick={AXIS_TICK}
            tickFormatter={(id: string) => formatShortDay(times.get(id) ?? 0)}
          />
          <YAxis tick={AXIS_TICK} width={65} tickFormatter={(ms: number) => `${ms} ms`} />
          <Tooltip
            cursor={{ fill: 'var(--border)', fillOpacity: 0.4 }}
            content={({ active, payload }) => {
              const row = payload?.[0]?.payload as (typeof rows)[number] | undefined;
              return active && row ? (
                <TipBox
                  title={row.url}
                  lines={[
                    formatDateTime(row.completedAt),
                    ...PARTS.map(({ key, label }) => `${label}: ${formatMs(row[key])}`),
                  ]}
                />
              ) : null;
            }}
          />
          {PARTS.map(({ key, label, color }) => (
            <Bar
              key={key}
              dataKey={key}
              name={label}
              stackId="time"
              fill={color}
              stroke="var(--surface)"
              maxBarSize={24}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      </Plot>
      <p className="muted chart-note">
        One bar per scan{points.length > MAX_BARS && `, latest ${MAX_BARS} of ${points.length}`}.
        Measured from our server, not by real visitors.
      </p>
    </Panel>
  );
}
