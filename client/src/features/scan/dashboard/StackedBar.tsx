/**
 * A single horizontal bar split into parts, with a legend that names every part and gives its
 * count and share. Plain HTML and CSS instead of a chart library: it is one row of boxes, and
 * the legend is real text, so screen readers get it without a chart summary. The coloured bar
 * itself is decorative (aria-hidden): every number it shows is also in the legend.
 */

export type SegmentTone = 'pass' | 'warn' | 'fail' | 'primary' | 'info' | 'neutral';

export interface Segment {
  label: string;
  value: number;
  tone: SegmentTone;
}

/** Share of the total as a whole percentage; 0 when the total is 0. */
export function percent(value: number, total: number): number {
  return total > 0 ? Math.round((value / total) * 100) : 0;
}

/** Unit names, singular then plural: `['link', 'links']`. */
export type Unit = readonly [one: string, many: string];

export function StackedBar({ segments, unit }: { segments: Segment[]; unit: Unit }) {
  const total = segments.reduce((sum, s) => sum + s.value, 0);
  const visible = segments.filter((s) => s.value > 0);
  return (
    <div className="stacked">
      <div className="stacked__bar" aria-hidden="true">
        {visible.map((s) => (
          <span
            key={s.label}
            className={`stacked__part tone--${s.tone}`}
            style={{ flexGrow: s.value }}
            title={`${s.label}: ${s.value}`}
          />
        ))}
      </div>
      <ul className="legend">
        {segments.map((s) => (
          <li key={s.label} className="legend__item">
            <span className={`legend__swatch tone--${s.tone}`} aria-hidden="true" />
            <span className="legend__label">{s.label}</span>
            <span className="legend__value">
              {s.value} {s.value === 1 ? unit[0] : unit[1]}
              {total > 0 && <span className="muted"> ({percent(s.value, total)}%)</span>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
