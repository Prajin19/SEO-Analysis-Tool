import type { ScanResult } from './scan.js';

/**
 * Pass / warn / fail checks over a scan's measurements.
 *
 * The scanner only **measures** (decision 006); this module **interprets** the measurements
 * against common recommendations. It is pure and deterministic, lives in `shared/` so the web
 * client can show it today, and so Milestone 6's rules-based report can reuse it. The ranges
 * are common SEO guidance, not Google rules: Google publishes no required lengths.
 */

/** Common SEO recommendations (not Google ranking rules), in Unicode code points. */
export const SEO_RECOMMENDATIONS = {
  /** Recommended title length. */
  titleLength: { min: 30, max: 60 },
  /** Recommended meta description length. */
  metaDescriptionLength: { min: 70, max: 160 },
} as const;

/**
 * Basic page-fetch performance thresholds, measured from our server (not Core Web Vitals).
 * The TTFB bounds follow web.dev's guidance: up to 0.8 s is good, over 1.8 s is poor.
 */
export const FETCH_PERFORMANCE_THRESHOLDS = {
  ttfbGoodMs: 800,
  ttfbPoorMs: 1800,
  /** More redirects than this before the page is reached earns a warning. */
  maxRedirects: 1,
} as const;

/** A section's overall result. */
export type CheckStatus = 'pass' | 'warn' | 'fail';

/** Every problem the checks can find. The names stay the same when the wording changes. */
export const PROBLEM_IDS = [
  'title-missing',
  'title-too-short',
  'title-too-long',
  'title-repeated',
  'description-missing',
  'description-too-short',
  'description-too-long',
  'description-repeated',
  'h1-missing',
  'h1-repeated',
  'heading-levels-skipped',
  'headings-empty',
  'canonical-missing',
  'canonical-repeated',
  'canonical-invalid',
  'canonical-other-host',
  'alt-missing',
  'broken-links',
  'http-error',
  'slow-response',
  'redirect-chain',
  'noindex',
  'language-missing',
  'viewport-missing',
] as const;
export type ProblemId = (typeof PROBLEM_IDS)[number];

interface Observation {
  message: string;
  /** What to change, for `warn` and `fail` findings: the fix list shows it next to the issue. */
  fix?: string;
}

/** Something to improve. A section has each problem at most once. */
export interface Problem extends Observation {
  level: 'warn' | 'fail';
  id: ProblemId;
}

/** One observation. `info` is shown but never changes the section's status. */
export type CheckFinding = Problem | (Observation & { level: 'pass' | 'info' });

export interface SectionCheck {
  /** The worst finding's level (`info` counts as pass). */
  status: CheckStatus;
  findings: CheckFinding[];
}

export const SCAN_CHECK_SECTIONS = [
  'title',
  'metaDescription',
  'headings',
  'canonical',
  'images',
  'links',
  'performance',
  'indexing',
] as const;
export type ScanCheckSection = (typeof SCAN_CHECK_SECTIONS)[number];

export type ScanChecks = Record<ScanCheckSection, SectionCheck>;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const isProblem = (finding: CheckFinding): finding is Problem =>
  finding.level === 'warn' || finding.level === 'fail';

/** Builds a section: its status is the worst finding; with no issues, the pass note is used. */
function section(findings: CheckFinding[], passMessage: string): SectionCheck {
  const issues = findings.filter(isProblem);
  const status: CheckStatus = issues.some((f) => f.level === 'fail')
    ? 'fail'
    : issues.length > 0
      ? 'warn'
      : 'pass';
  return {
    status,
    findings: issues.length > 0 ? findings : [{ level: 'pass', message: passMessage }, ...findings],
  };
}

function lengthFinding(
  id: 'title' | 'description',
  what: string,
  length: number,
  range: { min: number; max: number },
): Problem | null {
  if (length >= range.min && length <= range.max) return null;
  return {
    level: 'warn',
    id: length < range.min ? `${id}-too-short` : `${id}-too-long`,
    message: `${what} is ${plural(length, 'character')}; ${range.min}–${range.max} is recommended.`,
    fix:
      length < range.min
        ? `Lengthen it to at least ${range.min} characters with a specific, descriptive phrase.`
        : `Shorten it to at most ${range.max} characters so search results don't cut it off.`,
  };
}

function checkTitle({ title }: ScanResult): SectionCheck {
  const range = SEO_RECOMMENDATIONS.titleLength;
  if (title.count === 0) {
    return section(
      [
        {
          level: 'fail',
          id: 'title-missing',
          message: 'The page has no <title>.',
          fix: 'Add one <title> in the <head> that describes this page in 30–60 characters.',
        },
      ],
      '',
    );
  }
  const findings: CheckFinding[] = [];
  const length = lengthFinding('title', 'The title', title.length, range);
  if (length) findings.push(length);
  if (title.count > 1) {
    findings.push({
      level: 'warn',
      id: 'title-repeated',
      message: `The page has ${title.count} <title> elements; only the first one is used.`,
      fix: 'Remove the extra <title> elements and keep one.',
    });
  }
  return section(
    findings,
    `The title is ${plural(title.length, 'character')}, within the recommended ${range.min}–${range.max}.`,
  );
}

function checkMetaDescription({ metaDescription: meta }: ScanResult): SectionCheck {
  const range = SEO_RECOMMENDATIONS.metaDescriptionLength;
  if (meta.count === 0) {
    return section(
      [
        {
          level: 'warn',
          id: 'description-missing',
          message: 'No meta description: search engines will write their own snippet.',
          fix: 'Add <meta name="description"> summarizing the page in 70–160 characters.',
        },
      ],
      '',
    );
  }
  const findings: CheckFinding[] = [];
  const length = lengthFinding('description', 'The meta description', meta.length, range);
  if (length) findings.push(length);
  if (meta.count > 1) {
    findings.push({
      level: 'warn',
      id: 'description-repeated',
      message: `The page has ${meta.count} meta descriptions; keep exactly one.`,
      fix: 'Remove the extra meta description tags.',
    });
  }
  return section(
    findings,
    `The meta description is ${plural(meta.length, 'character')}, within the recommended ${range.min}–${range.max}.`,
  );
}

function checkHeadings({ headings }: ScanResult): SectionCheck {
  const findings: CheckFinding[] = [];
  if (headings.h1Count === 0) {
    findings.push({
      level: 'fail',
      id: 'h1-missing',
      message: 'The page has no H1 heading.',
      fix: 'Add one <h1> that states the main topic of the page.',
    });
  } else if (headings.h1Count > 1) {
    findings.push({
      level: 'warn',
      id: 'h1-repeated',
      message: `The page has ${headings.h1Count} H1 headings; one is recommended.`,
      fix: 'Keep one <h1> for the main topic and turn the others into <h2>.',
    });
  }
  if (headings.skips.length > 0) {
    const first = headings.skips[0];
    const example = first ? ` (e.g. h${first.from} → h${first.to})` : '';
    findings.push({
      level: 'warn',
      id: 'heading-levels-skipped',
      message: `Heading levels are skipped ${plural(headings.skips.length, 'time')}${example}.`,
      fix: 'Use heading levels in order (h2 under h1, h3 under h2) and style them with CSS instead.',
    });
  }
  if (headings.emptyCount > 0) {
    findings.push({
      level: 'warn',
      id: 'headings-empty',
      message: `${plural(headings.emptyCount, 'heading')} ${headings.emptyCount === 1 ? 'is' : 'are'} empty.`,
      fix: 'Give every heading text, or remove the empty heading elements.',
    });
  }
  return section(findings, 'One H1, and heading levels follow each other without gaps.');
}

function checkCanonical({ canonical }: ScanResult): SectionCheck {
  if (canonical.count === 0) {
    return section(
      [
        {
          level: 'warn',
          id: 'canonical-missing',
          message: 'No canonical link: duplicate URLs of this page may be indexed separately.',
          fix: 'Add <link rel="canonical" href="…"> with the absolute URL of this page.',
        },
      ],
      '',
    );
  }
  const findings: CheckFinding[] = [];
  if (canonical.count > 1) {
    findings.push({
      level: 'fail',
      id: 'canonical-repeated',
      message: `The page has ${canonical.count} canonical links; search engines may ignore them all.`,
      fix: 'Keep exactly one canonical link.',
    });
  }
  if (canonical.resolved === null) {
    findings.push({
      level: 'fail',
      id: 'canonical-invalid',
      message: 'The canonical link is not a valid URL.',
      fix: 'Set the canonical href to a valid absolute URL.',
    });
  } else if (canonical.sameHost === false) {
    findings.push({
      level: 'warn',
      id: 'canonical-other-host',
      message: 'The canonical link points to a different host.',
      fix: 'Point the canonical link at this site, unless the page really is a copy of the other one.',
    });
  }
  return section(findings, 'One canonical link, pointing to this site.');
}

function checkImages({ images }: ScanResult): SectionCheck {
  if (images.total === 0) return section([], 'The page has no images.');
  const findings: CheckFinding[] = [];
  if (images.missingAlt > 0) {
    findings.push({
      level: 'warn',
      id: 'alt-missing',
      message: `${images.missingAlt} of ${plural(images.total, 'image')} ${images.missingAlt === 1 ? 'has' : 'have'} no alt attribute.`,
      fix: 'Describe each image in its alt attribute, or use alt="" for purely decorative images.',
    });
  }
  const decorative = images.emptyAlt > 0 ? ` (${images.emptyAlt} marked decorative)` : '';
  return section(
    findings,
    `All ${plural(images.total, 'image')} have an alt attribute${decorative}.`,
  );
}

function checkLinks({ linkChecks }: ScanResult): SectionCheck {
  const findings: CheckFinding[] = [];
  if (linkChecks.broken.length > 0) {
    findings.push({
      level: 'fail',
      id: 'broken-links',
      message: `${plural(linkChecks.broken.length, 'link')} ${linkChecks.broken.length === 1 ? 'is' : 'are'} broken (404 or 410).`,
      fix: 'Update or remove the broken links (listed under Links).',
    });
  }
  if (linkChecks.unverified.length > 0) {
    findings.push({
      level: 'info',
      message: `${plural(linkChecks.unverified.length, 'link')} couldn't be verified (not counted as broken).`,
    });
  }
  return section(
    findings,
    linkChecks.checked === 0
      ? 'No links were checked.'
      : `No broken links among ${plural(linkChecks.checked, 'checked link')}.`,
  );
}

function checkPerformance({ fetchPerf }: ScanResult): SectionCheck {
  const t = FETCH_PERFORMANCE_THRESHOLDS;
  const findings: CheckFinding[] = [];
  if (fetchPerf.status >= 400) {
    findings.push({
      level: 'fail',
      id: 'http-error',
      message: `The page answered with HTTP ${fetchPerf.status}.`,
      fix: 'Make the page return HTTP 200, or redirect it to a page that does.',
    });
  }
  if (fetchPerf.ttfbMs > t.ttfbPoorMs) {
    findings.push({
      level: 'fail',
      id: 'slow-response',
      message: `Time to first byte was ${fetchPerf.ttfbMs} ms (over ${t.ttfbPoorMs} ms is slow).`,
      fix: 'Speed up the server response: cache pages, use a CDN, or reduce server-side work.',
    });
  } else if (fetchPerf.ttfbMs > t.ttfbGoodMs) {
    findings.push({
      level: 'warn',
      id: 'slow-response',
      message: `Time to first byte was ${fetchPerf.ttfbMs} ms (up to ${t.ttfbGoodMs} ms is good).`,
      fix: 'Speed up the server response: cache pages, use a CDN, or reduce server-side work.',
    });
  }
  if (fetchPerf.redirects > t.maxRedirects) {
    findings.push({
      level: 'warn',
      id: 'redirect-chain',
      message: `The page was reached after ${plural(fetchPerf.redirects, 'redirect')}.`,
      fix: 'Link straight to the final URL so visitors and crawlers skip the redirect chain.',
    });
  }
  return section(findings, `Time to first byte was ${fetchPerf.ttfbMs} ms.`);
}

function checkIndexing({ document }: ScanResult): SectionCheck {
  const findings: CheckFinding[] = [];
  if (document.robots.noindex) {
    findings.push({
      level: 'fail',
      id: 'noindex',
      message: 'The page tells search engines not to index it (noindex).',
      fix: 'If the page should appear in search, remove noindex from the robots meta tag and the X-Robots-Tag header.',
    });
  }
  if (document.lang === null) {
    findings.push({
      level: 'warn',
      id: 'language-missing',
      message: 'The <html> element has no lang attribute.',
      fix: 'Declare the page language, e.g. <html lang="en">.',
    });
  }
  if (document.viewport === null) {
    findings.push({
      level: 'warn',
      id: 'viewport-missing',
      message: 'No viewport meta tag: the page may not display well on mobile.',
      fix: 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.',
    });
  }
  return section(findings, 'The page can be indexed, and declares its language and viewport.');
}

/** Interprets a completed scan's measurements, section by section. */
export function evaluateScan(result: ScanResult): ScanChecks {
  return {
    title: checkTitle(result),
    metaDescription: checkMetaDescription(result),
    headings: checkHeadings(result),
    canonical: checkCanonical(result),
    images: checkImages(result),
    links: checkLinks(result),
    performance: checkPerformance(result),
    indexing: checkIndexing(result),
  };
}
