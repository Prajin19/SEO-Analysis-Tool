import { z } from 'zod';
import { SCAN_CHECK_SECTIONS, type ScanCheckSection, type ScanChecks } from './checks.js';
import { fixList, scoreChecks, type FixItem, type ScoreBand } from './score.js';

/**
 * The scan report (Milestone 6): a short summary and a prioritized list of fixes.
 *
 * Two sources produce the same shape:
 * - **ai**: Gemini interprets the computed checks (it never measures anything itself, and it
 *   never produces the score: that always comes from `scoreChecks`).
 * - **rules**: `buildRulesReport` turns the same checks into a report deterministically. It is
 *   the fallback whenever the AI is disabled, over its daily cap, failing, or returns output
 *   that doesn't pass validation, so a completed scan always gets a report.
 *
 * Lives in `shared/` so the server validates Gemini's output and the API response with the
 * same schemas the client uses to read them.
 */

export const REPORT_LIMITS = {
  /** Most items Gemini may return. */
  maxAiItems: 10,
  /** Most items any stored report may have (the rules report lists every finding). */
  maxItems: 30,
  summaryMax: 800,
  titleMax: 160,
  textMax: 800,
} as const;

export const ReportPrioritySchema = z.enum(['high', 'medium', 'low']);
export type ReportPriority = z.infer<typeof ReportPrioritySchema>;

export const ReportSectionSchema = z.enum(SCAN_CHECK_SECTIONS);

export const ReportItemSchema = z.object({
  section: ReportSectionSchema,
  priority: ReportPrioritySchema,
  /** What is wrong, in one line. */
  title: z.string().trim().min(1).max(REPORT_LIMITS.titleMax),
  /** Why it matters. */
  explanation: z.string().trim().min(1).max(REPORT_LIMITS.textMax),
  /** What to change. */
  fix: z.string().trim().min(1).max(REPORT_LIMITS.textMax),
});
export type ReportItem = z.infer<typeof ReportItemSchema>;

/** Exactly what Gemini must return. Anything else is rejected and the rules report is used. */
export const AiReportOutputSchema = z.object({
  summary: z.string().trim().min(1).max(REPORT_LIMITS.summaryMax),
  items: z.array(ReportItemSchema).max(REPORT_LIMITS.maxAiItems),
});
export type AiReportOutput = z.infer<typeof AiReportOutputSchema>;

/** Why a rules report was used instead of an AI one (null when no AI was needed). */
export const ReportFallbackReasonSchema = z.enum([
  /** No GEMINI_API_KEY is configured. */
  'AI_DISABLED',
  /** The app's daily Gemini call cap (GEMINI_DAILY_CAP) is reached. */
  'AI_DAILY_CAP',
  /** Gemini failed (error, timeout, blocked response) and retrying didn't help. */
  'AI_ERROR',
  /** Gemini answered, but the answer failed schema or grounding validation. */
  'AI_INVALID_OUTPUT',
]);
export type ReportFallbackReason = z.infer<typeof ReportFallbackReasonSchema>;

export const ReportSourceSchema = z.enum(['ai', 'rules']);
export type ReportSource = z.infer<typeof ReportSourceSchema>;

export const ReportSchema = z
  .object({
    source: ReportSourceSchema,
    /** The Gemini model that wrote an AI report; null for rules reports. */
    model: z.string().nullable(),
    fallbackReason: ReportFallbackReasonSchema.nullable(),
    summary: z.string().min(1).max(REPORT_LIMITS.summaryMax),
    items: z.array(ReportItemSchema).max(REPORT_LIMITS.maxItems),
    generatedAt: z.iso.datetime(),
  })
  .refine((r) => (r.source === 'ai' ? r.model !== null && r.fallbackReason === null : true), {
    message: 'an AI report names its model and has no fallback reason',
  });
export type Report = z.infer<typeof ReportSchema>;

/** The report's content, without its metadata. */
export type ReportContent = Pick<Report, 'summary' | 'items'>;

const PRIORITY_ORDER: Readonly<Record<ReportPriority, number>> = { high: 0, medium: 1, low: 2 };

/** Stable sort, high → low; equal priorities keep their order. */
export function sortByPriority(items: readonly ReportItem[]): ReportItem[] {
  return [...items].sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]);
}

/**
 * Maps `fixList`'s numeric priority (section weight × severity) to a label:
 * 30+ is high (a failed indexing, title or links section), 15–29 medium (any other failure,
 * or a warning in a heavy section), below 15 low (a warning in a 10-point section).
 */
export function priorityLabel(priority: number): ReportPriority {
  if (priority >= 30) return 'high';
  if (priority >= 15) return 'medium';
  return 'low';
}

/** Why each section matters, in one sentence: the rules report's "explanation". */
export const SECTION_RATIONALE: Readonly<Record<ScanCheckSection, string>> = {
  title:
    'The title is the clickable headline in search results and one of the strongest on-page signals of what the page is about.',
  metaDescription:
    'The meta description is often used as the snippet under the title in search results, so it affects how many people click.',
  headings:
    'Headings give the page a structure that search engines and screen readers use to understand its topics.',
  canonical:
    'The canonical link tells search engines which URL to index when the same content is reachable at several addresses.',
  images: 'Alt text describes images to search engines and to people using screen readers.',
  links: 'Broken links waste crawl budget and send visitors to dead ends.',
  performance:
    'A slow or failing server response delays everything else on the page and can hurt rankings and conversions.',
  indexing:
    'If a page can’t be indexed, or isn’t usable on mobile, it can’t perform well in search no matter how good the content is.',
};

const BAND_TEXT: Readonly<Record<ScoreBand, string>> = {
  good: 'good',
  'needs-work': 'needs work',
  poor: 'poor',
};

function toItem(fix: FixItem): ReportItem {
  return {
    section: fix.section,
    priority: priorityLabel(fix.priority),
    title: fix.message,
    explanation: SECTION_RATIONALE[fix.section],
    fix: fix.fix,
  };
}

/**
 * The deterministic report: every warning and problem from `fixList`, most important first,
 * with a summary built from the score. Same checks in, same report out.
 */
export function buildRulesReport(checks: ScanChecks): ReportContent {
  const score = scoreChecks(checks);
  const fixes = fixList(checks).slice(0, REPORT_LIMITS.maxItems);
  const scoreText = `SEO score ${score.total}/100 (${BAND_TEXT[score.band]}).`;
  const first = fixes[0];
  if (!first) {
    return {
      summary: `${scoreText} No problems were found in the checked areas; keep the page as it is.`,
      items: [],
    };
  }
  const failures = fixes.filter((f) => f.level === 'fail').length;
  const warnings = fixes.length - failures;
  const counts = [
    failures > 0 ? `${failures} problem${failures === 1 ? '' : 's'}` : null,
    warnings > 0 ? `${warnings} warning${warnings === 1 ? '' : 's'}` : null,
  ]
    .filter(Boolean)
    .join(' and ');
  return {
    summary: `${scoreText} Found ${counts}. Start with: ${first.message}`,
    items: fixes.map(toItem),
  };
}

/** Sections the AI may write about: those whose status is warn or fail. */
export function sectionsWithIssues(checks: ScanChecks): Set<ScanCheckSection> {
  return new Set(SCAN_CHECK_SECTIONS.filter((s) => checks[s].status !== 'pass'));
}

/**
 * Grounding rules for an AI report, on top of the schema: the AI may only describe problems
 * the checks found, and may not leave out a failure.
 *
 * - every item's section has status warn or fail (no invented issues on passing sections);
 * - every section with status fail has at least one item (no hidden critical problems);
 * - a page with no issues gets no items.
 *
 * Returns null when the output is grounded, otherwise the reason it isn't.
 */
export function groundingProblem(output: AiReportOutput, checks: ScanChecks): string | null {
  const allowed = sectionsWithIssues(checks);
  const invented = output.items.find((item) => !allowed.has(item.section));
  if (invented) return `item for section "${invented.section}", which has no issues`;
  const covered = new Set(output.items.map((item) => item.section));
  const missing = SCAN_CHECK_SECTIONS.find((s) => checks[s].status === 'fail' && !covered.has(s));
  if (missing) return `no item for failing section "${missing}"`;
  return null;
}
