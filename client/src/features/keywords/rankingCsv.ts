import type { Keyword, RankingSnapshot } from '@seo/shared';
import { toCsv } from '../../lib/csv';

const HEADER = [
  'Keyword',
  'Domain',
  'Country',
  'Checked at (UTC)',
  'Position',
  'In top 10',
  'Ranking page',
];

/**
 * One row per check, in the order given. A check outside the top 10 has an empty position and
 * "no", never 0 or 11, so averaging the column in a spreadsheet stays correct.
 */
export function rankingCsv(
  keyword: Pick<Keyword, 'term' | 'targetDomain' | 'country'>,
  snapshots: RankingSnapshot[],
): string {
  return toCsv(
    HEADER,
    snapshots.map((s) => [
      keyword.term,
      keyword.targetDomain,
      keyword.country.toUpperCase(),
      s.checkedAt,
      s.position,
      s.position === null ? 'no' : 'yes',
      s.url,
    ]),
  );
}

/** e.g. `ranking-best-running-shoes-2026-11-23-to-2026-12-23.csv` (UTC days, newest first in). */
export function rankingCsvName(term: string, snapshots: RankingSnapshot[]): string {
  // Letters and digits of any script are kept; anything unsafe in a file name becomes a hyphen.
  const slug = term
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');
  const day = (s: RankingSnapshot | undefined) => s?.checkedAt.slice(0, 10);
  const dates = `${day(snapshots.at(-1))}-to-${day(snapshots[0])}`;
  return ['ranking', slug, dates].filter(Boolean).join('-') + '.csv';
}
