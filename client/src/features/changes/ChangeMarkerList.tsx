import type { ReactNode } from 'react';
import { formatDate } from '../../lib/format';
import type { ChangeMarker } from './changeMarkers';
import { describeVerdict, FIELD_LABELS } from './verdictText';

/** The key to the lettered changes on a keyword's chart. */
export function ChangeMarkerList({
  markers,
  children,
}: {
  markers: ChangeMarker[];
  /** Shown under the list, such as a link to the details. */
  children?: ReactNode;
}) {
  if (markers.length === 0) return null;
  return (
    <div className="updates">
      <ul className="plain-list" aria-label="Changes to the watched page">
        {markers.map(({ letter, change }) => {
          const { label } = describeVerdict(change);
          return (
            <li key={change.seenAt}>
              <strong>{letter}</strong>{' '}
              {change.changes.map(({ field }) => FIELD_LABELS[field]).join(', ')}{' '}
              <span className="muted">({formatDate(change.seenAt)})</span>:{' '}
              {label.charAt(0).toLowerCase() + label.slice(1)}
            </li>
          );
        })}
      </ul>
      {children}
    </div>
  );
}
