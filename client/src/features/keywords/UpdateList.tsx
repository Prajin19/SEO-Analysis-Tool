import { UPDATES_CHECKED_ON, UPDATES_SOURCE_URL } from '@seo/shared';
import { formatDay } from '../../lib/format';
import type { UpdateMarker } from './algorithmUpdates';

/** The key to the chart's numbered update markers, with a switch to hide them. */
export function UpdateList({
  markers,
  shown,
  onShownChange,
}: {
  markers: UpdateMarker[];
  shown: boolean;
  onShownChange: (shown: boolean) => void;
}) {
  return (
    <div className="updates">
      {markers.length === 0 ? (
        <p>No Google ranking updates listed for these dates.</p>
      ) : (
        <>
          <label className="updates__toggle">
            <input
              type="checkbox"
              checked={shown}
              onChange={(event) => onShownChange(event.target.checked)}
            />
            Show Google updates ({markers.length})
          </label>
          {shown && (
            <ol className="updates__list" aria-label="Google updates">
              {markers.map((marker) => (
                <li key={marker.name}>
                  {marker.name}{' '}
                  <span className="muted">
                    ({formatDay(marker.start)} – {formatDay(marker.end)})
                  </span>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
      <p className="muted">
        From{' '}
        <a href={UPDATES_SOURCE_URL} rel="noreferrer">
          Google’s Search Status Dashboard
        </a>
        , last checked {formatDay(UPDATES_CHECKED_ON)}. A change during an update isn’t proof that
        the update caused it.
      </p>
    </div>
  );
}
