import type { CheckStatus, ScoreBand } from '@seo/shared';

/** How each score band is shown, shared by the score gauge and the dashboard tile. */
export const BAND: Record<ScoreBand, { label: string; tone: CheckStatus; icon: string }> = {
  good: { label: 'Good', tone: 'pass', icon: '✓' },
  'needs-work': { label: 'Needs work', tone: 'warn', icon: '!' },
  poor: { label: 'Poor', tone: 'fail', icon: '✕' },
};
