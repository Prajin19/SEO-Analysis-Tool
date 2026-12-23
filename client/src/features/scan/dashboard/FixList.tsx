import type { FixItem } from '@seo/shared';
import { StatusBadge } from '../../../components/StatusBadge';
import { SECTION_LABELS } from '../sectionLabels';

/**
 * Every warning and problem, most important first (the order comes from the shared `fixList`:
 * section weight × severity). An ordered list, because the order is the point.
 */
export function FixList({ items }: { items: FixItem[] }) {
  if (items.length === 0) {
    return (
      <p className="fix-list__empty">
        <StatusBadge status="pass" /> Nothing to fix: every check passed.
      </p>
    );
  }
  return (
    <ol className="fix-list">
      {items.map((item, i) => (
        <li key={i} className={`fix fix--${item.level}`}>
          <div className="fix__header">
            <StatusBadge status={item.level} />
            <span className="fix__section">{SECTION_LABELS[item.section]}</span>
          </div>
          <p className="fix__message">{item.message}</p>
          <p className="fix__advice">
            <strong>Fix: </strong>
            {item.fix}
          </p>
        </li>
      ))}
    </ol>
  );
}
