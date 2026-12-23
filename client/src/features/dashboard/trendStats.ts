import {
  SCAN_CHECK_SECTIONS,
  type CheckStatus,
  type Keyword,
  type ScanCheckSection,
  type ScanTrendPoint,
} from '@seo/shared';

/**
 * The dashboard's calculations: pure functions over the scan trend points (newest first, as the
 * API returns them). Charts only draw what these return, so every number can be tested.
 */

/** Hostname without a leading "www.", so both spellings count as one site. */
export function siteOf(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, '');
}

/** Whether a keyword's domain is this site, or one is a subdomain of the other. */
export function keywordIsForSite(keyword: Pick<Keyword, 'targetDomain'>, site: string): boolean {
  const domain = siteOf(keyword.targetDomain);
  return domain === site || domain.endsWith(`.${site}`) || site.endsWith(`.${domain}`);
}

/** Every site scanned, most recently scanned first. */
export function sitesOf(points: ScanTrendPoint[]): string[] {
  return [...new Set(points.map((p) => siteOf(p.hostname)))];
}

function mean(values: number[]): number {
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

/** Groups items by key, keeping their order. (Map.groupBy needs newer browsers than we target.) */
function groupBy<T, K>(items: T[], keyOf: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

/** The scans of each page (URL), newest first. */
function byPage(points: ScanTrendPoint[]): ScanTrendPoint[][] {
  return [...groupBy(points, (p) => p.url).values()];
}

/** The newest scan of each page: how things stand now, counting each page once. */
export function latestPerPage(points: ScanTrendPoint[]): ScanTrendPoint[] {
  return byPage(points).map((scans) => scans[0]!);
}

export interface Measure {
  /** Mean over the latest scan of each page. */
  value: number;
  pages: number;
  /** Mean change from first to latest scan, over pages scanned at least twice; null if none. */
  change: number | null;
}

export function measure(
  points: ScanTrendPoint[],
  read: (point: ScanTrendPoint) => number,
): Measure | null {
  const pages = byPage(points);
  if (pages.length === 0) return null;
  const rescanned = pages.filter((scans) => scans.length > 1);
  return {
    value: Math.round(mean(pages.map((scans) => read(scans[0]!)))),
    pages: pages.length,
    change:
      rescanned.length === 0
        ? null
        : Math.round(mean(rescanned.map((scans) => read(scans[0]!) - read(scans.at(-1)!)))),
  };
}

export type SectionHealth = Record<CheckStatus, number> & { section: ScanCheckSection };

/** How many pages pass, warn and fail each section, by their latest scan. */
export function sectionHealth(points: ScanTrendPoint[]): SectionHealth[] {
  const pages = latestPerPage(points);
  return SCAN_CHECK_SECTIONS.map((section) => {
    const count = (status: CheckStatus) =>
      pages.filter((page) => page.sections[section] === status).length;
    return { section, pass: count('pass'), warn: count('warn'), fail: count('fail') };
  });
}

/** One day's mean score per site. A site without a scan that day has no entry. */
export interface ScoreDay {
  /** Midnight of the day in the user's time zone. */
  time: number;
  scores: Record<string, number>;
}

/** Daily mean score of each of `sites`, oldest day first. */
export function scoreByDay(points: ScanTrendPoint[], sites: string[]): ScoreDay[] {
  const shown = points.filter((p) => sites.includes(siteOf(p.hostname)));
  const days = groupBy(shown, (p) => new Date(p.completedAt).setHours(0, 0, 0, 0));
  return [...days]
    .sort(([a], [b]) => a - b)
    .map(([time, scans]) => ({
      time,
      scores: Object.fromEntries(
        [...groupBy(scans, (p) => siteOf(p.hostname))].map(([site, own]) => [
          site,
          Math.round(mean(own.map((p) => p.score))),
        ]),
      ),
    }));
}

/** Fewer points than this can line up by chance, so no correlation is given. */
export const MIN_CORRELATION_POINTS = 5;

/** Pearson's r (−1 to 1), or null with too few points or a value that never varies. */
export function correlation(pairs: [number, number][]): number | null {
  if (pairs.length < MIN_CORRELATION_POINTS) return null;
  const mx = mean(pairs.map(([x]) => x));
  const my = mean(pairs.map(([, y]) => y));
  let [xy, xx, yy] = [0, 0, 0];
  for (const [x, y] of pairs) {
    xy += (x - mx) * (y - my);
    xx += (x - mx) ** 2;
    yy += (y - my) ** 2;
  }
  return xx === 0 || yy === 0 ? null : xy / Math.sqrt(xx * yy);
}

/** The strength of r in words, with the bounds the reference dashboard uses. */
export function describeCorrelation(r: number | null): string {
  if (r === null) return `Needs at least ${MIN_CORRELATION_POINTS} differing scans`;
  const size = Math.abs(r);
  const direction = r > 0 ? 'positive' : 'negative';
  const strength =
    size >= 0.7 ? `strong ${direction}` : size >= 0.4 ? `medium ${direction}` : 'weak';
  return `r = ${r.toFixed(2).replace('-', '−')}, ${strength}`;
}
