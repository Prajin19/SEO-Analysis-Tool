import type { DiffProblem } from '@seo/shared';
import type { PageCheck } from './checkPages.js';

/**
 * The result as Markdown, for the run's summary page and the pull request comment.
 *
 * Addresses come from pages that anyone may have written, so they only ever appear inside code
 * marks (`code`), where GitHub shows Markdown, HTML and @mentions as plain text.
 */

const MAX_URLS = 5;
const MAX_CODE_LENGTH = 200;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function code(text: string): string {
  const safe = text.replace(/`/g, '%60').replace(/\|/g, '%7C').replace(/\s+/g, ' ');
  return `\`${safe.length > MAX_CODE_LENGTH ? `${safe.slice(0, MAX_CODE_LENGTH)}…` : safe}\``;
}

/** Our own sentences mention tags such as <h1>, which GitHub would otherwise swallow. */
const text = (value: string) => value.replace(/</g, '&lt;').replace(/>/g, '&gt;');

function newProblems(check: PageCheck): number {
  if (check.kind === 'compared') return check.added.length + check.worse.length;
  return check.kind === 'new-page' ? check.problems.length : 0;
}

const isChecked = ({ kind }: PageCheck) => kind === 'compared' || kind === 'new-page';

export function summaryTitle(checks: PageCheck[]): string {
  const failing = checks.filter(({ kind }) => kind === 'page-fails').length;
  const checked = checks.filter(isChecked).length;
  const skipped = checks.length - checked - failing;
  const added = checks.reduce((sum, check) => sum + newProblems(check), 0);
  const fixed = checks.reduce(
    (sum, check) => sum + (check.kind === 'compared' ? check.fixed.length : 0),
    0,
  );
  if (checked + failing === 0) return 'SEO check: no page could be checked';
  const parts = [
    ...(failing > 0 ? [`${plural(failing, 'page')} ${failing === 1 ? 'fails' : 'fail'}`] : []),
    ...(added > 0 ? [plural(added, 'new problem')] : checked > 0 ? ['no new problems'] : []),
    ...(fixed > 0 ? [`${fixed} fixed`] : []),
    ...(skipped > 0 ? [`${plural(skipped, 'page')} not checked`] : []),
  ];
  return `SEO check: ${parts.join(', ')}`;
}

/**
 * Whether the change makes something worse. A preview that couldn't be read counts too: with
 * `fail-on-new-problems`, passing would claim a check that never happened.
 */
export function hasNewProblems(checks: PageCheck[]): boolean {
  return checks.some(
    (check) =>
      newProblems(check) > 0 ||
      check.kind === 'page-fails' ||
      check.kind === 'other-page' ||
      (check.kind === 'unreadable' && check.side === 'preview'),
  );
}

export function renderSummary(checks: PageCheck[]): string {
  const sections = checks.flatMap((check) => {
    const lines = details(check);
    return lines.length > 0 ? [`#### ${code(check.page)}`, lines.join('\n')] : [];
  });
  return [`### ${summaryTitle(checks)}`, scoreTable(checks), ...sections, footnote(checks)]
    .filter(Boolean)
    .join('\n\n');
}

function scoreTable(checks: PageCheck[]): string {
  const rows = checks.flatMap((check): [string, string | number, number][] => {
    if (check.kind === 'new-page') return [[check.page, 'not live yet', check.score]];
    if (check.kind !== 'compared') return [];
    return [[check.page, check.scores.before, check.scores.after]];
  });
  if (rows.length === 0) return '';
  return [
    '| Page | Live | This change |',
    '|---|---|---|',
    ...rows.map(([page, before, after]) => `| ${code(page)} | ${before} | **${after}** |`),
  ].join('\n');
}

function details(check: PageCheck): string[] {
  switch (check.kind) {
    case 'compared':
      return [
        ...check.added.map((problem) => withFix('New', problem)),
        ...check.worse.map(({ before, after }) => withFix('Worse', after, before)),
        ...check.improved.map(
          ({ before, after }) =>
            `- **Better:** ${text(after.message)} Before: ${text(before.message)}`,
        ),
        ...check.fixed.map(({ message, urls }) => `- **Fixed:** ${text(message)}${list(urls)}`),
        ...unsure(check.unsureLinks),
        ...(check.unchanged.length > 0
          ? [
              `- ${plural(check.unchanged.length, 'problem was', 'problems were')} there before ` +
                'and not caused by this change.',
            ]
          : []),
      ];
    case 'new-page':
      return [
        '- This is a new page: the live site doesn’t have it yet.',
        ...check.problems.map((problem) => withFix('To fix', problem)),
        ...unsure(check.unsureLinks),
      ];
    case 'page-fails':
      return [
        check.status === 401 || check.status === 403
          ? `- The changed page answers with error ${check.status}: it probably needs a login. ` +
            'For a protected Vercel preview, set `vercel-bypass-secret`.'
          : `- The changed page answers with error ${check.status}.`,
      ];
    case 'live-fails':
      return [
        `- Not compared: the live page answers with error ${check.status}, so there is nothing ` +
          'to compare with.',
      ];
    case 'other-page':
      return [
        `- Not compared: the preview leads to ${code(check.address)} instead. If that is a login ` +
          'page of Vercel, set `vercel-bypass-secret`.',
      ];
    case 'unreadable':
      return [
        `- Not compared: ${check.side === 'live' ? 'the live page' : 'the preview'} ` +
          `${REASONS[check.code] ?? `couldn’t be read (${check.code})`}.`,
      ];
  }
}

const REASONS: Record<string, string> = {
  TIMEOUT: 'took too long to answer',
  NETWORK_ERROR: 'couldn’t be reached',
  NOT_HTML: 'isn’t an HTML page',
  BODY_TOO_LARGE: 'is too large to check',
  TOO_MANY_REDIRECTS: 'redirects too many times',
  BLOCKED_ADDRESS:
    'has a private address. For a site running on the same machine, set `allow-local: true`',
  BLOCKED_REDIRECT: 'redirects to an address that isn’t allowed',
};

function withFix(label: string, problem: DiffProblem, before?: DiffProblem): string {
  const { message, urls } = problem;
  // The app's advice for links points to its own list of them.
  const fix = urls ? 'Update or remove these links.' : problem.fix;
  const earlier = before ? ` Before: ${text(before.message)}` : '';
  return `- **${label}:** ${text(message)}${list(urls)}${earlier}${fix ? ` *Fix:* ${text(fix)}` : ''}`;
}

function list(urls: string[] = []): string {
  if (urls.length === 0) return '';
  const more = urls.length > MAX_URLS ? ` and ${urls.length - MAX_URLS} more` : '';
  return ` ${urls.slice(0, MAX_URLS).map(code).join(', ')}${more}.`;
}

function unsure(urls: string[]): string[] {
  if (urls.length === 0) return [];
  return [
    `- **Not sure:** ${plural(urls.length, 'broken link')} may have another cause than this ` +
      `change, or may work once it is live:${list(urls)}`,
  ];
}

function footnote(checks: PageCheck[]): string {
  const compared = checks.filter((check) => check.kind === 'compared' || check.kind === 'new-page');
  if (compared.length === 0) return '';
  const noindex = compared.some(({ ignoredNoindex }) => ignoredNoindex)
    ? ', and the preview’s “noindex” header, which keeps previews out of search engines'
    : '';
  return `*Not compared: speed, which differs on every run${noindex}.*`;
}
