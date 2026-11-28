import { z } from 'zod';
import { ScanResultSchema } from './scan.js';
import { ReportStatusSchema, ScanStatusSchema } from './status.js';

/**
 * Request and response shapes of the HTTP API, shared by the server (validation) and the
 * client (typed requests). Dates travel as ISO-8601 strings.
 */

/** Longest URL accepted from a user, in characters. */
export const MAX_URL_LENGTH = 2048;

/** History page sizes. */
export const SCAN_LIST_LIMITS = { default: 20, max: 100 } as const;

function isAbsoluteHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Body of `POST /api/scans`. Only the shape of the URL is checked here: whether it may be
 * fetched (public address, allowed port, …) is decided by the scanner's SSRF policy, and a
 * blocked URL becomes a failed scan.
 */
export const CreateScanRequestSchema = z.object({
  url: z
    .string({ error: 'url is required and must be a string' })
    .trim()
    .min(1, 'url is required')
    .max(MAX_URL_LENGTH, `url must be at most ${MAX_URL_LENGTH} characters`)
    .refine(isAbsoluteHttpUrl, 'url must be an absolute http(s) URL'),
});
export type CreateScanRequest = z.infer<typeof CreateScanRequestSchema>;

/** A MongoDB ObjectId as a 24-character hex string. */
const IdSchema = z.string().regex(/^[0-9a-f]{24}$/, 'must be a 24-character hex id');
const IsoDateSchema = z.iso.datetime();

/** Why a scan failed: a stable machine-readable code plus a safe, human-readable message. */
export const ScanErrorSchema = z.object({ code: z.string(), message: z.string() });
export type ScanError = z.infer<typeof ScanErrorSchema>;

/** One scan in a history list: everything except the (large) result. */
export const ScanSummarySchema = z.object({
  id: IdSchema,
  url: z.string(),
  hostname: z.string(),
  scanStatus: ScanStatusSchema,
  scanError: ScanErrorSchema.nullable(),
  /**
   * Status of the AI report, kept separate from scanStatus. Always null until report
   * generation exists (Milestone 6): null means "no report requested".
   */
  reportStatus: ReportStatusSchema.nullable(),
  createdAt: IsoDateSchema,
  startedAt: IsoDateSchema,
  completedAt: IsoDateSchema.nullable(),
});
export type ScanSummary = z.infer<typeof ScanSummarySchema>;

/**
 * A full scan. The fields must agree with the status:
 * - `completed`: a result, no error, a completion time
 * - `failed`: an error, no result, a completion time
 * - `queued` / `running`: no result, no error, no completion time yet
 */
export const ScanSchema = ScanSummarySchema.extend({
  result: ScanResultSchema.nullable(),
}).refine(
  (scan) => {
    switch (scan.scanStatus) {
      case 'completed':
        return scan.result !== null && scan.scanError === null && scan.completedAt !== null;
      case 'failed':
        return scan.result === null && scan.scanError !== null && scan.completedAt !== null;
      default:
        return scan.result === null && scan.scanError === null && scan.completedAt === null;
    }
  },
  { message: 'result, scanError and completedAt must match scanStatus' },
);
export type Scan = z.infer<typeof ScanSchema>;

/** Response of `GET /api/scans`: newest first; pass `nextCursor` back as `cursor` for more. */
export const ScanListResponseSchema = z.object({
  items: z.array(ScanSummarySchema).max(SCAN_LIST_LIMITS.max),
  nextCursor: IdSchema.nullable(),
});
export type ScanListResponse = z.infer<typeof ScanListResponseSchema>;

/** Every API error uses this shape. */
export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

/** Response of `GET /api/health` when the API and its database are up. */
export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
  db: z.literal('up'),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
