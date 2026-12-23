import {
  AiReportOutputSchema,
  buildRulesReport,
  evaluateScan,
  fixList,
  groundingProblem,
  scoreChecks,
  sortByPriority,
  type ReportFallbackReason,
  type ScanResult,
} from '@seo/shared';
import type { ObjectId } from 'mongodb';
import { findAppError } from '../lib/errors.js';
import type { ScanRepository, StoredReport } from '../models/scanRepository.js';
import { GeminiError, type GeminiClient } from './geminiClient.js';
import { buildReportPrompt } from './prompt.js';

/**
 * Turns a completed scan into a report: AI when possible, rules otherwise.
 *
 * The decision, in order:
 * 1. No issues at all → rules report (there is nothing for an AI to prioritize; saves a call).
 * 2. No Gemini client (no GEMINI_API_KEY) → rules, `AI_DISABLED`.
 * 3. Daily cap reached → rules, `AI_DAILY_CAP`.
 * 4. Gemini call:
 *    - a valid, grounded answer → AI report (items re-sorted high → low);
 *    - an answer that fails the schema or grounding → rules, `AI_INVALID_OUTPUT` (not retried:
 *      the same prompt would likely produce the same kind of answer, and it would cost a call);
 *    - a temporary error (429, 5xx, timeout) on a non-final attempt → **thrown**, so BullMQ
 *      retries the job; on the final attempt → rules, `AI_ERROR`;
 *    - any other error → rules, `AI_ERROR`.
 *
 * So the only way this function throws is a retryable Gemini error with attempts left: the
 * fallback guarantees every other path ends in a report.
 */

export interface BuildReportDeps {
  /** null when AI reports are disabled. */
  gemini: GeminiClient | null;
  /** Reserves one Gemini call against the daily cap; false when the cap is reached. */
  reserveAiCall: () => Promise<boolean>;
  logError: (message: string, err: unknown) => void;
  now: () => Date;
}

export async function buildReport(
  result: ScanResult,
  { isFinalAttempt }: { isFinalAttempt: boolean },
  { gemini, reserveAiCall, logError, now }: BuildReportDeps,
): Promise<StoredReport> {
  const checks = evaluateScan(result);
  const rules = (fallbackReason: ReportFallbackReason | null): StoredReport => ({
    source: 'rules',
    model: null,
    fallbackReason,
    ...buildRulesReport(checks),
    generatedAt: now(),
  });

  if (fixList(checks).length === 0) return rules(null);
  if (!gemini) return rules('AI_DISABLED');
  if (!(await reserveAiCall())) return rules('AI_DAILY_CAP');

  let answer: unknown;
  try {
    answer = await gemini.generateJson(buildReportPrompt(result, checks, scoreChecks(checks)));
  } catch (err) {
    if (err instanceof GeminiError && err.retryable && !isFinalAttempt) throw err;
    const appError = findAppError(err);
    logError(
      `AI report failed (${appError?.code ?? 'unexpected error'}); using the rules report`,
      err,
    );
    return rules('AI_ERROR');
  }

  const parsed = AiReportOutputSchema.safeParse(answer);
  if (!parsed.success) {
    logError('AI report rejected: output does not match the schema', parsed.error);
    return rules('AI_INVALID_OUTPUT');
  }
  const problem = groundingProblem(parsed.data, checks);
  if (problem) {
    logError(`AI report rejected: ${problem}`, undefined);
    return rules('AI_INVALID_OUTPUT');
  }
  return {
    source: 'ai',
    model: gemini.model,
    fallbackReason: null,
    summary: parsed.data.summary,
    items: sortByPriority(parsed.data.items),
    generatedAt: now(),
  };
}

export type ReportJobOutcome =
  | {
      status: 'completed';
      source: StoredReport['source'];
      fallbackReason: ReportFallbackReason | null;
    }
  | { status: 'skipped'; reason: string };

export interface ProcessReportDeps extends BuildReportDeps {
  scans: ScanRepository;
}

/**
 * One report job: load the scan, claim it (`generating`), build the report, save it.
 *
 * Idempotent, because a job can run more than once (a retry, or a restart re-queuing open
 * reports): a scan whose report is already completed or failed is skipped, and the save only
 * succeeds from `generating`, so a finished report is never overwritten.
 */
export async function processReportJob(
  scanId: ObjectId,
  { isFinalAttempt }: { isFinalAttempt: boolean },
  deps: ProcessReportDeps,
): Promise<ReportJobOutcome> {
  const scan = await deps.scans.findForReport(scanId);
  if (!scan) return { status: 'skipped', reason: 'scan not found' };
  if (scan.scanStatus !== 'completed' || !scan.result) {
    return { status: 'skipped', reason: 'scan is not completed' };
  }
  if (scan.reportStatus !== 'pending' && scan.reportStatus !== 'generating') {
    return { status: 'skipped', reason: `report is ${scan.reportStatus ?? 'not requested'}` };
  }
  if (!(await deps.scans.markReportGenerating(scanId))) {
    return { status: 'skipped', reason: 'report is no longer open' };
  }

  const report = await buildReport(scan.result, { isFinalAttempt }, deps);
  if (!(await deps.scans.saveReport(scanId, report))) {
    return { status: 'skipped', reason: 'report was finished elsewhere' };
  }
  return { status: 'completed', source: report.source, fallbackReason: report.fallbackReason };
}
