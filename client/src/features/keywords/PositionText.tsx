import type { Keyword } from '@seo/shared';

/** "Position 3", "Not in top 10", or "Not checked yet". */
export function PositionText({
  keyword,
}: {
  keyword: Pick<Keyword, 'lastPosition' | 'lastCheckedAt'>;
}) {
  if (keyword.lastCheckedAt === null) return <span className="muted">Not checked yet</span>;
  if (keyword.lastPosition === null) return <span>Not in top 10</span>;
  return <span>Position {keyword.lastPosition}</span>;
}
