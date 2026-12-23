import type { CheckStatus } from '@seo/shared';

const LABELS: Record<CheckStatus, string> = { pass: 'Pass', warn: 'Warning', fail: 'Fail' };
const ICONS: Record<CheckStatus, string> = { pass: '✓', warn: '!', fail: '✕' };

/** Pass / warning / fail, shown with an icon and a word as well as a colour. */
export function StatusBadge({ status }: { status: CheckStatus }) {
  return (
    <span className={`badge badge--${status}`}>
      <span aria-hidden="true">{ICONS[status]}</span> {LABELS[status]}
    </span>
  );
}
