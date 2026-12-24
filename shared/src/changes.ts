import { METRIC_LIMITS, type ScanResult } from './scan.js';

/**
 * What the owner changed on a page, found by comparing two scans of it.
 *
 * Only things an edit to the page changes are compared. Left out on purpose:
 * - speed and page size, which differ on every scan
 * - links that newly broke: usually the other site's doing, and the scan page already lists them
 * - body text, which the scanner doesn't measure
 */

export const PAGE_CHANGE_FIELDS = [
  'address',
  'title',
  'metaDescription',
  'mainHeading',
  'headingOutline',
  'canonical',
  'robots',
  'language',
  'viewport',
  'missingAlt',
  'brokenLinks',
] as const;
export type PageChangeField = (typeof PAGE_CHANGE_FIELDS)[number];

export interface PageChange {
  field: PageChangeField;
  /** The value in words or as written on the page; null when the page had none. */
  from: string | null;
  to: string | null;
}

/** A text, marked when the page repeats the element: removing a duplicate is an edit too. */
function withCopies(text: string | null, count: number): string | null {
  return count > 1 ? `${text ?? ''} (${count} copies)` : text;
}

function robotsText({ document: { robots } }: ScanResult): string {
  return `${robots.noindex ? 'noindex' : 'index'}, ${robots.nofollow ? 'nofollow' : 'follow'}`;
}

/** Fields compared by their value alone. */
const VALUES: [PageChangeField, (result: ScanResult) => string | null][] = [
  ['title', ({ title }) => withCopies(title.text, title.count)],
  ['metaDescription', ({ metaDescription: meta }) => withCopies(meta.text, meta.count)],
  ['mainHeading', ({ headings }) => headings.h1Texts.join(' | ') || null],
  ['headingOutline', ({ headings }) => headings.levels.map((n) => `H${n}`).join(' ') || null],
  [
    'canonical',
    ({ canonical }) => withCopies(canonical.resolved ?? canonical.href, canonical.count),
  ],
  ['robots', robotsText],
  ['language', ({ document }) => document.lang],
  ['viewport', ({ document }) => document.viewport],
  ['missingAlt', ({ images }) => String(images.missingAlt)],
];

/**
 * How many of the links that were broken before are certainly fixed or removed now. A link that
 * couldn't be verified this time, or that fell outside the checked links, may still be broken.
 */
function fixedLinks(before: ScanResult, after: ScanResult): number {
  const stillBroken = new Set(after.linkChecks.broken.map((link) => link.url));
  const unverified = new Set(after.linkChecks.unverified.map((link) => link.url));
  const checked = new Set(after.links.candidates);
  const sawEveryLink = after.links.candidates.length < METRIC_LIMITS.maxLinkCandidates;
  return before.linkChecks.broken.filter(
    ({ url }) =>
      !stillBroken.has(url) && !unverified.has(url) && (sawEveryLink || checked.has(url)),
  ).length;
}

/** What changed from one scan of a page to a later one; empty when nothing did. */
export function findPageChanges(before: ScanResult, after: ScanResult): PageChange[] {
  // Another final address is another page: its other differences all follow from that.
  if (before.url !== after.url) return [{ field: 'address', from: before.url, to: after.url }];

  const changes: PageChange[] = [];
  for (const [field, read] of VALUES) {
    const [from, to] = [read(before), read(after)];
    if (from !== to) changes.push({ field, from, to });
  }
  const fixed = fixedLinks(before, after);
  if (fixed > 0) {
    const broken = before.linkChecks.broken.length;
    changes.push({ field: 'brokenLinks', from: String(broken), to: String(broken - fixed) });
  }
  return changes;
}

/** A completed scan of a page, as far as change detection needs it. */
export interface PageScan {
  /** When the scan finished (ISO 8601). */
  completedAt: string;
  result: ScanResult;
}

export interface ChangeEvent {
  /** The last scan without the change and the first one with it: the edit happened in between. */
  since: string;
  seenAt: string;
  changes: PageChange[];
}

/**
 * Every change in a page's scans, oldest first. The scans may be in any order. Error pages are
 * skipped: a short outage would otherwise look like everything changed, and then changed back.
 */
export function findChangeEvents(scans: PageScan[]): ChangeEvent[] {
  const usable = scans
    .filter((scan) => scan.result.fetchPerf.status < 400)
    .sort((a, b) => Date.parse(a.completedAt) - Date.parse(b.completedAt));
  return usable.slice(1).flatMap((after, i) => {
    const before = usable[i]!; // slice(1) shifts by one, so index i is the scan before
    const changes = findPageChanges(before.result, after.result);
    return changes.length === 0
      ? []
      : [{ since: before.completedAt, seenAt: after.completedAt, changes }];
  });
}
