import type { ComparedPage, Comparison } from '@seo/shared';
import type { ReactNode } from 'react';
import { formatDate } from '../../lib/format';
import { shortAddress } from '../changes/ChangeCard';
import { describeNoGaps, describeYours, FEATURE_LABELS, UNREADABLE } from './comparisonText';

/** One comparison: what is missing, then the pages side by side. Shared by the app and the demo. */
export function ComparisonView({
  term,
  comparison,
  children,
}: {
  term: string;
  comparison: Comparison;
  /** Shown at the end, such as a link to what to do next. */
  children?: ReactNode;
}) {
  const { yours, others, gaps, rankedAt, comparedAt } = comparison;
  return (
    <>
      <p className="muted">
        “{term}” · {yours.position ? `You were at ${yours.position}` : 'You weren’t in the top 10'}{' '}
        on {formatDate(rankedAt)} · compared {formatDate(comparedAt)}
      </p>
      <h3>What they have and you don’t</h3>
      {gaps.length > 0 ? (
        <ul className="edits" aria-label="What they have and you don’t">
          {gaps.map(({ feature, have, read }) => (
            <li key={feature}>
              <strong>{FEATURE_LABELS[feature]}:</strong> {have} of the {read} pages we could read
              have it. {describeYours(feature, comparison)}
            </li>
          ))}
        </ul>
      ) : (
        <p>{describeNoGaps(comparison)}</p>
      )}

      <div className="table-wrap">
        <table className="comparison">
          <caption>Side by side</caption>
          <thead>
            <tr>
              <th scope="col">Page</th>
              <th scope="col">Keyword in title</th>
              <th scope="col">Main heading</th>
              <th scope="col">Description</th>
              <th scope="col">Text</th>
              <th scope="col">Structured data</th>
              <th scope="col">Words</th>
            </tr>
          </thead>
          <tbody>
            {others.map((page) => (
              <PageRow key={page.url} page={page} />
            ))}
            <PageRow page={yours} isYours />
          </tbody>
        </table>
      </div>
      <p className="muted">
        “No” means not in these words: search engines also understand similar ones. A longer page
        isn’t better by itself.
      </p>
      <p className="muted">
        These are differences, not proven reasons. Links from other sites, reputation and what
        searchers want also matter, and we can’t measure those.
      </p>
      {children}
    </>
  );
}

function PageRow({ page, isYours = false }: { page: ComparedPage; isYours?: boolean }) {
  const { position, url, facts, unreadable } = page;
  return (
    <tr className={isYours ? 'comparison__yours' : undefined}>
      <th scope="row">
        {position ?? '–'}. <span className="url">{shortAddress(url)}</span>{' '}
        {isYours && <span className="tag">Your page</span>}
      </th>
      {facts ? (
        <>
          <YesNo value={facts.keywordInTitle} />
          <YesNo value={facts.keywordInHeading} />
          <YesNo value={facts.keywordInDescription} />
          <YesNo value={facts.keywordInText} />
          <td>{facts.structuredData.join(', ') || 'None'}</td>
          <td>{facts.words.toLocaleString()}</td>
        </>
      ) : (
        <td colSpan={6} className="muted">
          Couldn’t read this page: {unreadable && UNREADABLE[unreadable]}.
        </td>
      )}
    </tr>
  );
}

const YesNo = ({ value }: { value: boolean }) => <td>{value ? 'Yes' : <strong>No</strong>}</td>;
