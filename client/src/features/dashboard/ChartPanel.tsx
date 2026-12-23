import { useId, type ReactElement, type ReactNode } from 'react';
import { ResponsiveContainer } from 'recharts';

export interface LegendItem {
  label: string;
  color: string;
  /** Line charts: the line's dash pattern. Without it the key is a square. */
  line?: { dash: string | undefined };
}

/** The key to a chart's series. Lines show their dash, so colour isn't the only cue. */
export function ChartLegend({ items }: { items: LegendItem[] }) {
  return (
    <ul className="chart-key">
      {items.map(({ label, color, line }) => (
        <li key={label}>
          <svg width={line ? 28 : 12} height="12" aria-hidden="true">
            {line ? (
              <line
                x2="28"
                y1="6"
                y2="6"
                stroke={color}
                strokeWidth="2"
                strokeDasharray={line.dash}
              />
            ) : (
              <rect width="12" height="12" rx="2" fill={color} />
            )}
          </svg>
          {label}
        </li>
      ))}
    </ul>
  );
}

/** One dashboard card: a heading and its content. */
export function Panel({
  title,
  wide = false,
  children,
}: {
  title: string;
  wide?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className={wide ? 'card panel panel--wide' : 'card panel'} aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

/** A chart with a text summary for screen readers, who can't read the drawing itself. */
export function Plot({
  summary,
  height = 260,
  children,
}: {
  summary: string;
  height?: number;
  children: ReactElement;
}) {
  return (
    <div className="chart-plot" role="img" aria-label={summary}>
      <ResponsiveContainer width="100%" height={height}>
        {children}
      </ResponsiveContainer>
    </div>
  );
}

/** Tooltip box for charts whose points need more than Recharts' label and value. */
export function TipBox({ title, lines }: { title: string; lines: string[] }) {
  return (
    <div className="chart-tip">
      <b className="url">{title}</b>
      {lines.map((line) => (
        <div key={line}>{line}</div>
      ))}
    </div>
  );
}
