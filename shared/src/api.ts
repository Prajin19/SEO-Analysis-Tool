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

// ---------------------------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------------------------

/**
 * Password length limits, in **UTF-8 bytes**, not characters. bcrypt only uses the first
 * 72 bytes of a password and silently ignores the rest, so a longer password would give a
 * false sense of security. Because the limit is in bytes, "é" counts as 2 and most emoji as 4.
 */
export const PASSWORD_LIMITS = { minBytes: 8, maxBytes: 72 } as const;

/** Longest email address accepted (the practical limit for an address). */
export const MAX_EMAIL_LENGTH = 254;

/** UTF-8 byte length; TextEncoder works the same in Node and in browsers. */
function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

/** Email, trimmed and lowercased, so "Ann@Example.com " and "ann@example.com" are one account. */
const EmailSchema = z
  .string({ error: 'email is required and must be a string' })
  .trim()
  .toLowerCase()
  .max(MAX_EMAIL_LENGTH, `email must be at most ${MAX_EMAIL_LENGTH} characters`)
  .pipe(z.email('email must be a valid email address'));

/** Never trimmed or changed: spaces and any other characters are part of the password. */
const passwordString = () => z.string({ error: 'password is required and must be a string' });

const atMostMaxBytes = (value: string) => utf8ByteLength(value) <= PASSWORD_LIMITS.maxBytes;
const MAX_BYTES_MESSAGE = `password must be at most ${PASSWORD_LIMITS.maxBytes} bytes (UTF-8)`;

/** Body of `POST /api/auth/register`. */
export const RegisterRequestSchema = z.object({
  email: EmailSchema,
  password: passwordString()
    .refine((value) => utf8ByteLength(value) >= PASSWORD_LIMITS.minBytes, {
      message: `password must be at least ${PASSWORD_LIMITS.minBytes} bytes (UTF-8)`,
    })
    .refine(atMostMaxBytes, { message: MAX_BYTES_MESSAGE }),
});
export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;

/**
 * Body of `POST /api/auth/login`. Only the 72-byte maximum is enforced, not the minimum, so
 * accounts keep working even if the registration rules change later. A wrong password is a
 * 401 decided by the server, not a validation error.
 */
export const LoginRequestSchema = z.object({
  email: EmailSchema,
  password: passwordString()
    .min(1, 'password is required')
    .refine(atMostMaxBytes, { message: MAX_BYTES_MESSAGE }),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

/** A user as the API returns it. There is no password field: the hash never leaves the server. */
export const UserSchema = z.object({
  id: IdSchema,
  email: z.string(),
  createdAt: IsoDateSchema,
});
export type User = z.infer<typeof UserSchema>;

/** Response of register, login and `GET /api/auth/me`. The session itself is only in the cookie. */
export const AuthResponseSchema = z.object({ user: UserSchema });
export type AuthResponse = z.infer<typeof AuthResponseSchema>;
