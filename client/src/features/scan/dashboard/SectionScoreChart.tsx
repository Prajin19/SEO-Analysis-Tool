import type { CheckStatus, ScanScore } from '@seo/shared';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Rectangle,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type BarShapeProps,
} from 'recharts';
import { StatusBadge } from '../../../components/StatusBadge';
import { SECTION_LABELS, SECTION_SHORT_LABELS } from '../sectionLabels';

/**
 * Points per section as horizontal stacked bars. Each bar is as long as the section's weight:
 * the solid part is what it earned, the pale part what it lost, both in the section's status
 * colour. Horizontal because the section names are long and read better on the Y axis.
 *
 * Colour per bar uses the `shape` prop: Recharts 3 deprecates `<Cell>` for this.
 */

interface Row {
  label: string;
  status: CheckStatus;
  earned: number;
  lost: number;
}

const SOLID: Record<CheckStatus, string> = {
  pass: 'var(--pass)',
  warn: 'var(--warn-mark)',
  fail: 'var(--fail)',
};
const PALE: Record<CheckStatus, string> = {
  pass: 'var(--pass-bg)',
  warn: 'var(--warn-bg)',
  fail: 'var(--fail-bg)',
};

const MAX_WEIGHT = 20;

/** One sentence listing every section's points, for screen readers. */
export function sectionChartSummary(score: ScanScore): string {
  const parts = score.sections.map(
    (s) => `${SECTION_LABELS[s.section]} ${s.points} of ${s.weight}`,
  );
  return `Points earned by section: ${parts.join(', ')}.`;
}

function statusOf(props: BarShapeProps): CheckStatus {
  return (props.payload as Row).status;
}

export function SectionScoreChart({ score }: { score: ScanScore }) {
  const rows: Row[] = score.sections.map((s) => ({
    label: SECTION_SHORT_LABELS[s.section],
    status: s.status,
    earned: s.points,
    lost: s.weight - s.points,
  }));
  return (
    <figure className="chart">
      <div
        className="chart__plot chart__plot--short"
        role="img"
        aria-label={sectionChartSummary(score)}
      >
        <ResponsiveContainer width="100%" height={280}>
          <BarChart
            data={rows}
            layout="vertical"
            margin={{ top: 5, right: 20, bottom: 5, left: 5 }}
          >
            <CartesianGrid horizontal={false} stroke="var(--border)" strokeDasharray="3 3" />
            <XAxis type="number" domain={[0, MAX_WEIGHT]} ticks={[0, 5, 10, 15, 20]} />
            <YAxis type="category" dataKey="label" width={110} />
            <Tooltip
              formatter={(value, name) => [
                `${String(value)} points`,
                name === 'earned' ? 'Earned' : 'Lost',
              ]}
            />
            <Bar
              dataKey="earned"
              stackId="points"
              isAnimationActive={false}
              shape={(props: BarShapeProps) => (
                <Rectangle {...props} fill={SOLID[statusOf(props)]} />
              )}
            />
            <Bar
              dataKey="lost"
              stackId="points"
              isAnimationActive={false}
              shape={(props: BarShapeProps) => (
                <Rectangle
                  {...props}
                  fill={PALE[statusOf(props)]}
                  stroke={SOLID[statusOf(props)]}
                />
              )}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <figcaption className="muted">
        Each bar is as long as the section’s weight. The solid part is the points earned: all of it
        for a pass, half for a warning, none for a fail.
      </figcaption>
      <details className="chart__table">
        <summary>Show as a table</summary>
        <table>
          <caption className="visually-hidden">Points by section</caption>
          <thead>
            <tr>
              <th scope="col">Section</th>
              <th scope="col">Status</th>
              <th scope="col">Points</th>
            </tr>
          </thead>
          <tbody>
            {score.sections.map((s) => (
              <tr key={s.section}>
                <th scope="row">{SECTION_LABELS[s.section]}</th>
                <td>
                  <StatusBadge status={s.status} />
                </td>
                <td>
                  {s.points} of {s.weight}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
