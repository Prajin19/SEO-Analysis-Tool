import {
  SCAN_TRENDS_MAX,
  scoreScan,
  type CheckStatus,
  type ScanCheckSection,
  type ScanError,
  type ScanResult,
} from '@seo/shared';
import type { ObjectId } from 'mongodb';
import { AppError, findAppError } from '../lib/errors.js';
import { createInFlightTracker, type InFlightTracker } from '../lib/inFlight.js';
import { logErrorRedacted } from '../lib/redact.js';
import type {
  CompletedScan,
  ListOptions,
  Owner,
  ScanDocument,
  ScanPage,
  ScanRepository,
} from '../models/scanRepository.js';
import type { SafeHttpClient } from '../net/safeHttp.js';
import { runScan } from '../scanner/runScan.js';

/**
 * Business logic for scans: create (and, in this milestone, run synchronously), get, list.
 *
 * `createScan` works in two separate phases, so the two kinds of failure are never mixed up:
 *
 * 1. **Scanning.** `runScan()` either returns a result or throws. Any error thrown here is a
 *    property of the scanned site (blocked address, timeout, not HTML, …) or a scanner bug,
 *    so it is turned into a scan outcome and stored as a failed scan.
 * 2. **Persistence.** The outcome is saved with `markCompleted`/`markFailed`. Errors here are
 *    database problems and are thrown unchanged, never stored as a "failed scan". If a save
 *    reports that no running scan was updated, that is a state-transition error
 *    (SCAN_STATE_CONFLICT), not something to ignore.
 *
 * So every scan that was created reaches `completed` or `failed`, unless MongoDB itself fails
 * while saving the outcome. In that case the scan stays `running`, and interrupted-scan
 * cleanup marks it failed on the next startup.
 */

export type ScanFunction = (client: SafeHttpClient, url: string) => Promise<ScanResult>;

/** Queues a completed scan's report job (BullMQ). */
export type EnqueueReport = (scanId: ObjectId) => Promise<void>;

export interface ScanServiceDeps {
  repo: ScanRepository;
  http: SafeHttpClient;
  /** The scanner; defaults to the real `runScan()`. Tests may inject a stub. */
  scan?: ScanFunction;
  /** Where unexpected scanner errors are logged (default: console). */
  logError?: (message: string, err: unknown) => void;
  /** Tracks scans in progress, so shutdown can wait for them (default: a private tracker). */
  inFlight?: InFlightTracker;
  /**
   * Report generation (Milestone 6). When set, a completed scan's report is requested
   * (`reportStatus: 'pending'`) and its job queued. null leaves `reportStatus` null.
   */
  enqueueReport?: EnqueueReport | null;
}

/** One scan's plotted numbers (see ScanTrendPointSchema). */
export interface ScanTrend {
  scan: CompletedScan;
  score: number;
  sections: Record<ScanCheckSection, CheckStatus>;
}

export interface ScanService {
  createScan(owner: Owner, url: string): Promise<ScanDocument>;
  /** @throws AppError NOT_FOUND if the scan doesn't exist or belongs to someone else. */
  getScan(owner: Owner, id: ObjectId): Promise<ScanDocument>;
  listScans(owner: Owner, options: ListOptions): Promise<ScanPage>;
  /** The owner's completed scans since `from`, scored, newest first (at most SCAN_TRENDS_MAX). */
  scanTrends(owner: Owner, from?: Date): Promise<{ items: ScanTrend[]; truncated: boolean }>;
}

/** Message stored for scanner errors that aren't classified AppErrors (i.e. bugs). */
export const UNEXPECTED_SCAN_ERROR: ScanError = {
  code: 'INTERNAL_ERROR',
  message: 'An unexpected error occurred during the scan',
};

type ScanOutcome = { ok: true; result: ScanResult } | { ok: false; error: ScanError };

export function createScanService({
  repo,
  http,
  scan = runScan,
  logError = logErrorRedacted,
  inFlight = createInFlightTracker(),
  enqueueReport = null,
}: ScanServiceDeps): ScanService {
  /**
   * Marks the report pending, then queues its job. Never fails the scan request: if the
   * queue is unreachable the report stays `pending`, and the next startup queues it again.
   */
  async function requestReport(owner: Owner, id: ObjectId): Promise<void> {
    if (!enqueueReport) return;
    if (!(await repo.requestReport(owner, id))) return;
    try {
      await enqueueReport(id);
    } catch (err) {
      logError('Could not queue the report job; it will be queued again at startup', err);
    }
  }

  /** Phase 1: scanning. Never throws; every scanner error becomes an outcome. */
  async function scanUrl(url: string): Promise<ScanOutcome> {
    try {
      return { ok: true, result: await scan(http, url) };
    } catch (err) {
      const appError = findAppError(err);
      if (appError) return { ok: false, error: { code: appError.code, message: appError.message } };
      // An unclassified error is a bug in our code. Log it, but store only a generic message,
      // so internal details never reach users.
      logError('Unexpected error while scanning', err);
      return { ok: false, error: UNEXPECTED_SCAN_ERROR };
    }
  }

  async function runCreateScan(owner: Owner, url: string): Promise<ScanDocument> {
    const hostname = hostnameOf(url);
    const scanDoc = await repo.insertRunning(owner, { url, hostname });

    const outcome = await scanUrl(url);

    // Phase 2: persistence. Errors from here on are database errors and propagate as-is.
    const saved = outcome.ok
      ? await repo.markCompleted(owner, scanDoc._id, outcome.result)
      : await repo.markFailed(owner, scanDoc._id, outcome.error);
    if (!saved) throw stateConflict(scanDoc._id);
    if (outcome.ok) await requestReport(owner, scanDoc._id);

    const finished = await repo.findById(owner, scanDoc._id);
    if (!finished) throw stateConflict(scanDoc._id);
    return finished;
  }

  return {
    // Tracked from start to finish, even if the HTTP client disconnects, so a graceful
    // shutdown can wait for the scan to be saved.
    createScan: (owner, url) => inFlight.track(runCreateScan(owner, url)),

    async getScan(owner, id) {
      const scanDoc = await repo.findById(owner, id);
      if (!scanDoc) throw new AppError('NOT_FOUND', 'Scan not found');
      return scanDoc;
    },

    listScans: (owner, options) => repo.list(owner, options),

    async scanTrends(owner, from) {
      // One extra scan is fetched to learn whether any were left out.
      const scans = await repo.listCompleted(owner, { limit: SCAN_TRENDS_MAX + 1, from });
      return {
        items: scans.slice(0, SCAN_TRENDS_MAX).map(toTrend),
        truncated: scans.length > SCAN_TRENDS_MAX,
      };
    },
  };
}

/** Scored on request, not stored: a changed scoring rule then applies to old scans too. */
function toTrend(scan: CompletedScan): ScanTrend {
  const { total, sections } = scoreScan(scan.result);
  return {
    scan,
    score: total,
    sections: Object.fromEntries(sections.map((s) => [s.section, s.status])) as Record<
      ScanCheckSection,
      CheckStatus
    >,
  };
}

/** Lowercase hostname of an absolute http(s) URL; anything else is a validation error. */
function hostnameOf(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new AppError('VALIDATION_ERROR', 'url must be an absolute http(s) URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AppError('VALIDATION_ERROR', 'url must be an absolute http(s) URL');
  }
  return parsed.hostname.toLowerCase();
}

/** The scan's final status couldn't be saved because it was no longer a running scan. */
function stateConflict(id: ObjectId): AppError {
  return new AppError(
    'SCAN_STATE_CONFLICT',
    'The scan result could not be saved: the scan was not in the running state',
    { scanId: id.toHexString() },
  );
}
