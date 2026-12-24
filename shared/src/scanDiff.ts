import { evaluateScan, type ProblemId } from './checks.js';
import { METRIC_LIMITS, type ScanResult } from './scan.js';
import { fixList, scoreScan, type FixItem } from './score.js';

/**
 * What a change does to a page: the live version against a preview of the changed one.
 *
 * The preview sits at another address and often on another kind of server, which alone would look
 * like new problems. So the preview's scan is first corrected for that (`fairScan`), and then both
 * go through the same checks and score as every other scan. Pure and deterministic.
 */

export interface DiffProblem extends FixItem {
  /** The links concerned, for `broken-links`. */
  urls?: string[];
}

export type ScanDiff =
  /** The changed page answers with an error, so there is nothing to check. */
  | { kind: 'page-fails'; status: number }
  /** The live page answers with an error other than "not found", so there is nothing to compare. */
  | { kind: 'live-fails'; status: number }
  | NewPage
  | {
      kind: 'compared';
      /** `after` gets the live page's speed, so only the change itself moves the score. */
      scores: { before: number; after: number };
      /** Each list has the most important problem first. */
      added: DiffProblem[];
      worse: ProblemPair[];
      improved: ProblemPair[];
      fixed: DiffProblem[];
      unchanged: DiffProblem[];
      /** The preview's noindex header wasn't counted: hosts add it to keep previews out of search. */
      ignoredNoindex: boolean;
      /** Broken links that can't be blamed on the change, or called fixed by it. */
      unsureLinks: string[];
    };

/** A page the live site doesn't have yet: there is nothing to compare, so all problems count. */
export interface NewPage {
  kind: 'new-page';
  score: number;
  problems: DiffProblem[];
  ignoredNoindex: boolean;
  unsureLinks: string[];
}

/** The same problem on both pages, but more or less of it. */
export interface ProblemPair {
  before: DiffProblem;
  after: DiffProblem;
}

export function diffScans(live: ScanResult, preview: ScanResult): ScanDiff {
  const [liveStatus, previewStatus] = [live.fetchPerf.status, preview.fetchPerf.status];
  if (previewStatus >= 400) return { kind: 'page-fails', status: previewStatus };
  if (isMissing(liveStatus)) return checkNewPage(live.url, preview);
  if (liveStatus >= 400) return { kind: 'live-fails', status: liveStatus };

  const links = compareLinks(live, preview);
  const ignoredNoindex =
    hasOnlyNoindexHeader(preview) &&
    // Otherwise the live site sends that header too, so it isn't just the preview's.
    !noindexSources(live).includes('x-robots-tag');
  // Links that may still be broken keep costing what they cost the live page.
  const broken = new Set([...links.added, ...links.unchanged, ...links.unsureOnLive]);
  const { ttfbMs, redirects } = live.fetchPerf;
  const fair = fairScan(preview, live.url, { ignoredNoindex, broken, ttfbMs, redirects });

  const [before, after] = [problemsOf(live), problemsOf(fair)];
  const result = {
    added: [...missingFrom(before, after), ...brokenLinks(preview, links.added)],
    fixed: [...missingFrom(after, before), ...brokenLinks(live, links.fixed)],
    unchanged: brokenLinks(preview, links.unchanged),
    worse: [] as ProblemPair[],
    improved: [] as ProblemPair[],
  };
  for (const problem of after) {
    const earlier = before.find(({ id }) => id === problem.id);
    if (!earlier || problem.id === 'broken-links') continue;
    const difference = amount(problem.id, fair) - amount(problem.id, live);
    if (difference === 0) result.unchanged.push(problem);
    else result[difference > 0 ? 'worse' : 'improved'].push({ before: earlier, after: problem });
  }
  return {
    kind: 'compared',
    scores: { before: scoreScan(live).total, after: scoreScan(fair).total },
    ...result,
    added: byPriority(result.added),
    fixed: byPriority(result.fixed),
    unchanged: byPriority(result.unchanged),
    ignoredNoindex,
    unsureLinks: links.unsure,
  };
}

/** The changed page on its own. `liveUrl` is any address on the live site. */
export function checkNewPage(liveUrl: string, preview: ScanResult): NewPage {
  const broken = preview.linkChecks.broken.map(({ url }) => url);
  const unsureLinks = broken.filter((url) => maybeNotLiveYet(url, liveUrl, preview.url));
  const urls = broken.filter((url) => !unsureLinks.includes(url));
  const ignoredNoindex = hasOnlyNoindexHeader(preview);
  const fair = fairScan(preview, liveUrl, {
    ignoredNoindex,
    broken: new Set(urls),
    ttfbMs: 0,
    redirects: 0,
  });
  const problems = problemsOf(fair).map((problem) =>
    problem.id === 'broken-links' ? { ...problem, urls } : problem,
  );
  return { kind: 'new-page', score: scoreScan(fair).total, problems, ignoredNoindex, unsureLinks };
}

/** Whether the live site doesn't have the page, rather than being down. */
export const isMissing = (status: number) => status === 404 || status === 410;

const problemsOf = (scan: ScanResult): DiffProblem[] => fixList(evaluateScan(scan));

const byPriority = (problems: DiffProblem[]) =>
  [...problems].sort((a, b) => b.priority - a.priority);

/** Broken links are left out: they are compared one by one. */
const missingFrom = (others: DiffProblem[], problems: DiffProblem[]) =>
  problems.filter(({ id }) => id !== 'broken-links' && !others.some((other) => other.id === id));

/** How much of a problem there is, for those that can grow. */
const AMOUNTS: Partial<Record<ProblemId, (scan: ScanResult) => number>> = {
  'title-repeated': ({ title }) => title.count,
  'description-repeated': ({ metaDescription }) => metaDescription.count,
  'h1-repeated': ({ headings }) => headings.h1Count,
  'heading-levels-skipped': ({ headings }) => headings.skips.length,
  'headings-empty': ({ headings }) => headings.emptyCount,
  'canonical-repeated': ({ canonical }) => canonical.count,
  'alt-missing': ({ images }) => images.missingAlt,
};
const amount = (id: ProblemId, scan: ScanResult) => AMOUNTS[id]?.(scan) ?? 0;

/** The preview's scan without what comes from being a preview. */
function fairScan(
  preview: ScanResult,
  liveUrl: string,
  fair: { ignoredNoindex: boolean; broken: Set<string>; ttfbMs: number; redirects: number },
): ScanResult {
  const { document, canonical, linkChecks } = preview;
  const target = canonical.resolved;
  return {
    ...preview,
    document: fair.ignoredNoindex
      ? { ...document, robots: { ...document.robots, noindex: false } }
      : document,
    // A preview should name the live address as the original.
    canonical:
      target !== null && siteHost(target) === siteHost(liveUrl)
        ? { ...canonical, sameHost: true }
        : canonical,
    // Speed differs on every run, and a preview's server isn't the live one.
    fetchPerf: { ...preview.fetchPerf, ttfbMs: fair.ttfbMs, redirects: fair.redirects },
    linkChecks: {
      ...linkChecks,
      broken: [...fair.broken].map((url) => ({ url, status: 404 })),
    },
  };
}

/** Where the page says noindex. Older scans only say where any robots rule came from. */
function noindexSources({ document: { robots } }: ScanResult) {
  return robots.noindex ? (robots.noindexSources ?? robots.sources) : [];
}

const hasOnlyNoindexHeader = (scan: ScanResult) => {
  const sources = noindexSources(scan);
  return sources.length === 1 && sources[0] === 'x-robots-tag';
};

/** The live site can't have a page yet that arrives with this change. */
const maybeNotLiveYet = (url: string, liveUrl: string, previewUrl: string) =>
  siteHost(url) === siteHost(liveUrl) && siteHost(liveUrl) !== siteHost(previewUrl);

/** Host and port, without "www.". */
export const siteHost = (url: string) => new URL(url).host.replace(/^www\./, '');

interface LinkDiff {
  added: string[];
  fixed: string[];
  unchanged: string[];
  unsure: string[];
  /** Those of `unsure` that were broken on the live page. */
  unsureOnLive: string[];
}

/** Compares broken links one by one. Links within the site match by path: its address differs. */
function compareLinks(live: ScanResult, preview: ScanResult): LinkDiff {
  const [liveHost, previewHost] = [siteHost(live.url), siteHost(preview.url)];
  const key = (url: string) => {
    if (siteHost(url) !== liveHost && siteHost(url) !== previewHost) return url;
    const { pathname, search } = new URL(url);
    return pathname + search;
  };
  const keys = (links: { url: string }[]) => new Set(links.map(({ url }) => key(url)));
  /** Whether this scan leaves open if the link is broken: not verified, or beyond the limit. */
  const leavesOpen = ({ links, linkChecks }: ScanResult) => {
    const unverified = keys(linkChecks.unverified);
    const checked = new Set(links.candidates.map(key));
    const sawEveryLink = links.candidates.length < METRIC_LIMITS.maxLinkCandidates;
    return (url: string) => unverified.has(key(url)) || (!sawEveryLink && !checked.has(key(url)));
  };
  const diff: LinkDiff = { added: [], fixed: [], unchanged: [], unsure: [], unsureOnLive: [] };

  const brokenLive = keys(live.linkChecks.broken);
  const openOnLive = leavesOpen(live);
  for (const { url } of preview.linkChecks.broken) {
    if (brokenLive.has(key(url))) diff.unchanged.push(url);
    else if (maybeNotLiveYet(url, live.url, preview.url) || openOnLive(url)) diff.unsure.push(url);
    else diff.added.push(url);
  }

  const brokenPreview = keys(preview.linkChecks.broken);
  const openOnPreview = leavesOpen(preview);
  for (const { url } of live.linkChecks.broken) {
    if (brokenPreview.has(key(url))) continue;
    if (openOnPreview(url)) {
      diff.unsure.push(url);
      diff.unsureOnLive.push(url);
    } else diff.fixed.push(url);
  }
  return diff;
}

/** The usual finding, worded for these links only. */
function brokenLinks(scan: ScanResult, urls: string[]): DiffProblem[] {
  const broken = urls.map((url) => ({ url, status: 404 as const }));
  return problemsOf({ ...scan, linkChecks: { ...scan.linkChecks, broken } })
    .filter(({ id }) => id === 'broken-links')
    .map((problem) => ({ ...problem, urls }));
}
