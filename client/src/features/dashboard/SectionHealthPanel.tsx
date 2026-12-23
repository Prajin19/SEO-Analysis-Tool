import type { ScanTrendPoint } from '@seo/shared';
import { Bar, BarChart, CartesianGrid, Tooltip, XAxis, YAxis } from 'recharts';
import { SECTION_SHORT_LABELS } from '../scan/sectionLabels';
import { ChartLegend, Panel, Plot } from './ChartPanel';
import { AXIS_TICK, GRID, TOOLTIP_TEXT } from './series';
import { sectionHealth } from './trendStats';

const STATUSES = [
  { key: 'pass', label: 'Pass', color: 'var(--pass)' },
  { key: 'warn', label: 'Warning', color: 'var(--warn-mark)' },
  { key: 'fail', label: 'Fail', color: 'var(--fail)' },
] as const;

/** Which sections need work across all pages, from each page's latest scan. */
export function SectionHealthPanel({ points }: { points: ScanTrendPoint[] }) {
  const rows = sectionHealth(points).map((row) => ({
    ...row,
    label: SECTION_SHORT_LABELS[row.section],
  }));
  return (
    <Panel title="Health by section">
      <ChartLegend items={STATUSES.map(({ label, color }) => ({ label, color }))} />
      <Plot
        summary={`Pages by result: ${rows.map((r) => `${r.label} ${r.pass} pass, ${r.warn} warning, ${r.fail} fail`).join('; ')}.`}
        height={280}
      >
        <BarChart data={rows} layout="vertical" margin={{ top: 5, right: 15, bottom: 5, left: 0 }}>
          <CartesianGrid {...GRID} horizontal={false} />
          <XAxis type="number" domain={[0, 'dataMax']} allowDecimals={false} tick={AXIS_TICK} />
          <YAxis type="category" dataKey="label" width={110} tick={AXIS_TICK} interval={0} />
          <Tooltip itemStyle={TOOLTIP_TEXT} cursor={{ fill: 'var(--border)', fillOpacity: 0.4 }} />
          {STATUSES.map(({ key, label, color }) => (
            <Bar
              key={key}
              dataKey={key}
              name={label}
              stackId="pages"
              fill={color}
              stroke="var(--surface)"
              maxBarSize={18}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      </Plot>
      <p className="muted chart-note">Number of pages, by each page’s latest scan.</p>
      <details className="chart__table">
        <summary>Show as a table</summary>
        <table>
          <caption className="visually-hidden">Pages by section and result</caption>
          <thead>
            <tr>
              <th scope="col">Section</th>
              {STATUSES.map(({ key, label }) => (
                <th key={key} scope="col">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.section}>
                <th scope="row">{row.label}</th>
                {STATUSES.map(({ key }) => (
                  <td key={key}>{row[key]}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </Panel>
  );
}
