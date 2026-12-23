import type { ReactNode } from 'react';

/** A row of summary tiles. A description list, so each figure is announced with its label. */
export function StatTiles({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label}>
      <dl className="stats">{children}</dl>
    </section>
  );
}

interface StatTileProps {
  label: string;
  value: ReactNode;
  /** What the figure covers, e.g. "2 of 3 checks in the top 10". */
  note?: ReactNode;
  tone?: 'pass' | 'fail' | null;
}

export function StatTile({ label, value, note, tone }: StatTileProps) {
  return (
    <div className="stat">
      <dt>{label}</dt>
      <dd className={tone ? `stat__value stat__value--${tone}` : 'stat__value'}>{value}</dd>
      {note && <dd className="stat__note">{note}</dd>}
    </div>
  );
}
