import { SCORE_BANDS, type ScanScore } from '@seo/shared';
import { BAND } from '../scoreBand';

/**
 * The overall score as a ring. A hand-written SVG instead of a chart: it is one circle with a
 * dash offset, and a library would add weight without adding anything. The ring is decorative;
 * the score and its band are also given as text.
 */

const RADIUS = 52;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export function ScoreGauge({ score }: { score: ScanScore }) {
  const band = BAND[score.band];
  const filled = (CIRCUMFERENCE * score.total) / 100;
  return (
    <div className="gauge">
      <svg className="gauge__ring" viewBox="0 0 120 120" aria-hidden="true">
        <circle cx="60" cy="60" r={RADIUS} className="gauge__track" />
        {score.total > 0 && (
          <circle
            cx="60"
            cy="60"
            r={RADIUS}
            className={`gauge__value tone-stroke--${band.tone}`}
            strokeDasharray={`${filled} ${CIRCUMFERENCE}`}
            transform="rotate(-90 60 60)"
          />
        )}
        <text x="60" y="56" className="gauge__number">
          {score.total}
        </text>
        <text x="60" y="80" className="gauge__outof">
          of 100
        </text>
      </svg>
      <p className="visually-hidden">
        SEO score: {score.total} out of 100, {band.label.toLowerCase()}.
      </p>
      <p>
        <span className={`badge badge--${band.tone}`} aria-hidden="true">
          <span>{band.icon}</span> {band.label}
        </span>
      </p>
      <p className="muted gauge__bands">
        {SCORE_BANDS.good}+ good · {SCORE_BANDS.needsWork}–{SCORE_BANDS.good - 1} needs work · below{' '}
        {SCORE_BANDS.needsWork} poor
      </p>
    </div>
  );
}
