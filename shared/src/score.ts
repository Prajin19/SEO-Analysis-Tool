import {
  evaluateScan,
  isProblem,
  SCAN_CHECK_SECTIONS,
  type CheckStatus,
  type ProblemId,
  type ScanCheckSection,
  type ScanChecks,
} from './checks.js';
import type { ScanResult } from './scan.js';

/**
 * A 0–100 score and a prioritized fix list, derived from `evaluateScan`'s pass/warn/fail checks.
 *
 * Pure and deterministic, like the checks: the same scan always gets the same score, the web
 * dashboard and Milestone 6's report use the same numbers, and the AI never invents a score.
 *
 * The model is deliberately simple so it can be explained in one sentence: each section has a
 * fixed weight (summing to 100) and earns all of it for a pass, half for a warning and nothing
 * for a fail. A learned or opaque weighting was rejected: there is no training data, and a
 * score users can't trace back to findings is not actionable.
 */

/**
 * How much each section counts, out of 100. Indexing weighs most because a noindex page can't
 * rank at all; the title and broken links are the next most visible problems in search.
 */
export const SECTION_WEIGHTS: Readonly<Record<ScanCheckSection, number>> = {
  indexing: 20,
  title: 15,
  links: 15,
  metaDescription: 10,
  headings: 10,
  canonical: 10,
  images: 10,
  performance: 10,
};

/** Share of a section's weight earned for each status. */
export const STATUS_CREDIT: Readonly<Record<CheckStatus, number>> = {
  pass: 1,
  warn: 0.5,
  fail: 0,
};

/**
 * Score bands, matching the ones Lighthouse uses (90+ good, 50–89 needs work, below 50 poor),
 * so they look familiar to anyone who has run a page audit.
 */
export const SCORE_BANDS = { good: 90, needsWork: 50 } as const;
export type ScoreBand = 'good' | 'needs-work' | 'poor';

export interface SectionScore {
  section: ScanCheckSection;
  status: CheckStatus;
  weight: number;
  /** Points earned: weight × status credit. */
  points: number;
}

export interface ScanScore {
  /** 0–100, rounded to a whole number. */
  total: number;
  band: ScoreBand;
  /** In `SCAN_CHECK_SECTIONS` order. */
  sections: SectionScore[];
}

export function scoreBand(total: number): ScoreBand {
  if (total >= SCORE_BANDS.good) return 'good';
  if (total >= SCORE_BANDS.needsWork) return 'needs-work';
  return 'poor';
}

export function scoreChecks(checks: ScanChecks): ScanScore {
  const sections = SCAN_CHECK_SECTIONS.map((section): SectionScore => {
    const { status } = checks[section];
    const weight = SECTION_WEIGHTS[section];
    return { section, status, weight, points: weight * STATUS_CREDIT[status] };
  });
  const total = Math.round(sections.reduce((sum, s) => sum + s.points, 0));
  return { total, band: scoreBand(total), sections };
}

export interface FixItem {
  section: ScanCheckSection;
  id: ProblemId;
  level: 'warn' | 'fail';
  /** What is wrong. */
  message: string;
  /** What to change. */
  fix: string;
  /**
   * Sort key: section weight × severity (fail 2, warn 1). A failed title (15 × 2 = 30) ranks
   * above a warning about indexing (20 × 1 = 20), and both above a missing alt text (10 × 1).
   */
  priority: number;
}

const SEVERITY = { warn: 1, fail: 2 } as const;

/**
 * Every warning and problem, most important first. Ties keep the section order, then the order
 * of the findings within the section, so the list is stable between renders and runs.
 */
export function fixList(checks: ScanChecks): FixItem[] {
  const items: FixItem[] = [];
  for (const section of SCAN_CHECK_SECTIONS) {
    for (const finding of checks[section].findings) {
      if (!isProblem(finding)) continue;
      items.push({
        section,
        id: finding.id,
        level: finding.level,
        message: finding.message,
        fix: finding.fix ?? 'See the details for this section.',
        priority: SECTION_WEIGHTS[section] * SEVERITY[finding.level],
      });
    }
  }
  // Array.prototype.sort is stable, so equal priorities keep the order built above.
  return items.sort((a, b) => b.priority - a.priority);
}

/** Convenience for callers that only have the measurements. */
export function scoreScan(result: ScanResult): ScanScore {
  return scoreChecks(evaluateScan(result));
}
