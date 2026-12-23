import type { Keyword } from '@seo/shared';
import { Link } from 'react-router';
import { PositionText } from './PositionText';

/** Compact keyword list for the dashboard. */
export function KeywordSummaryList({ keywords }: { keywords: Keyword[] }) {
  return (
    <ul className="item-list">
      {keywords.map((keyword) => (
        <li key={keyword.id} className="item">
          <Link to={`/keywords/${keyword.id}`} className="item__title">
            {keyword.term}
          </Link>
          <span className="item__meta">
            {keyword.targetDomain} · {keyword.country.toUpperCase()} ·{' '}
            <PositionText keyword={keyword} />
          </span>
        </li>
      ))}
    </ul>
  );
}
