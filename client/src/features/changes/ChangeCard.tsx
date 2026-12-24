import type { ComparedDays, JudgedChange } from '@seo/shared';
import { useId, type ReactNode } from 'react';
import { formatDate } from '../../lib/format';
import { describeMove, describeVerdict, FIELD_LABELS, type VerdictText } from './verdictText';

const ICONS: Record<VerdictText['tone'], string> = {
  pass: '✓',
  fail: '✕',
  warn: '?',
  neutral: '–',
};

/** Host and path, without the scheme every page shares. */
export function shortAddress(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '');
}

/**
 * One change to a watched page: what was edited, the verdict, and the ranking around it. The page
 * using it decides where the chart's data comes from: the API, or the demo's sample data.
 */
export function ChangeCard({
  keyword,
  pageUrl,
  change,
  now,
  headingLevel: Heading = 'h2',
  renderChart,
}: {
  keyword: ReactNode;
  pageUrl: string;
  change: JudgedChange;
  now?: Date;
  headingLevel?: 'h2' | 'h3';
  renderChart: (compared: ComparedDays) => ReactNode;
}) {
  const headingId = useId();
  const { label, tone, detail } = describeVerdict(change, now);
  return (
    <article className="card stack change-card" aria-labelledby={headingId}>
      <div className="change-card__header">
        <div>
          <Heading id={headingId} className="url">
            {shortAddress(pageUrl)}
          </Heading>
          <p className="muted">
            Changed {formatDate(change.seenAt)} · keyword {keyword}
          </p>
        </div>
        <span className={`badge badge--${tone}`}>
          <span aria-hidden="true">{ICONS[tone]}</span> <span>{label}</span>
        </span>
      </div>
      <ul className="edits" aria-label="What changed">
        {change.changes.map(({ field, from, to }) => (
          <li key={field}>
            <strong>{FIELD_LABELS[field]}:</strong> <EditValue value={from} />
            <span className="edits__arrow">
              <span className="visually-hidden"> changed to </span>
            </span>
            <EditValue value={to} />
          </li>
        ))}
      </ul>
      <p>{detail}</p>
      {change.otherKeywords.length > 0 && (
        <p className="muted">
          Over the same days,{' '}
          {change.otherKeywords
            .map(({ term, before, after }) => `“${term}” ${describeMove(before, after)}`)
            .join(' and ')}
          .
        </p>
      )}
      {'compared' in change.verdict && renderChart(change.verdict.compared)}
    </article>
  );
}

/** Long values, such as the outline of a page with many headings, are cut short. */
const MAX_VALUE_LENGTH = 200;

function EditValue({ value }: { value: string | null }) {
  if (value === null || value === '') {
    return <span className="muted">{value === null ? 'none' : 'empty'}</span>;
  }
  return value.length > MAX_VALUE_LENGTH ? `${value.slice(0, MAX_VALUE_LENGTH)}…` : value;
}
