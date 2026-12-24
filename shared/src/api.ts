import { z } from 'zod';
import { PAGE_CHANGE_FIELDS } from './changes.js';
import { SCAN_CHECK_SECTIONS } from './checks.js';
import {
  ComparedPageSchema,
  COMPARISON_OBSTACLES,
  OwnPageSchema,
  PageGapSchema,
} from './comparison.js';
import { isIsoCountryCode } from './countries.js';
import { ScanResultSchema } from './scan.js';
import { ReportSchema } from './report.js';
import { ReportStatusSchema, ScanStatusSchema } from './status.js';
import { CANT_TELL_REASONS } from './verdict.js';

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
const PageUrlSchema = z
  .string({ error: 'url is required and must be a string' })
  .trim()
  .min(1, 'url is required')
  .max(MAX_URL_LENGTH, `url must be at most ${MAX_URL_LENGTH} characters`)
  .refine(isAbsoluteHttpUrl, 'url must be an absolute http(s) URL');
export const CreateScanRequestSchema = z.object({ url: PageUrlSchema });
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
   * Status of the report, kept separate from scanStatus so the metrics stay available even if
   * report generation fails. null means "no report requested" (failed scans, and scans made
   * before reports existed).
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
  /** The report: present exactly when reportStatus is `completed`. */
  report: ReportSchema.nullable(),
})
  .refine(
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
  )
  .refine((scan) => (scan.report !== null) === (scan.reportStatus === 'completed'), {
    message: 'report must be present exactly when reportStatus is completed',
  })
  .refine((scan) => scan.reportStatus === null || scan.scanStatus === 'completed', {
    message: 'only a completed scan can have a report status',
  });
export type Scan = z.infer<typeof ScanSchema>;

/** Response of `GET /api/scans`: newest first; pass `nextCursor` back as `cursor` for more. */
export const ScanListResponseSchema = z.object({
  items: z.array(ScanSummarySchema).max(SCAN_LIST_LIMITS.max),
  nextCursor: IdSchema.nullable(),
});
export type ScanListResponse = z.infer<typeof ScanListResponseSchema>;

/** Most scans one trends response covers (the newest ones). */
export const SCAN_TRENDS_MAX = 200;

/** Query of `GET /api/scans/trends`. `from` is inclusive and applies to `completedAt`. */
export const ScanTrendsQuerySchema = z.object({
  from: z.iso
    .datetime({ offset: true, error: 'from must be an ISO 8601 date-time with a timezone' })
    .optional(),
});

/**
 * One completed scan, reduced to the numbers the dashboard plots. The score and section statuses
 * come from the same shared functions as the scan page, so the two can't disagree.
 */
export const ScanTrendPointSchema = z.object({
  id: IdSchema,
  url: z.string(),
  hostname: z.string(),
  completedAt: IsoDateSchema,
  score: z.number().int().min(0).max(100),
  sections: z.record(z.enum(SCAN_CHECK_SECTIONS), z.enum(['pass', 'warn', 'fail'])),
  ttfbMs: z.number().int().nonnegative(),
  totalMs: z.number().int().nonnegative(),
  htmlBytes: z.number().int().nonnegative(),
});
export type ScanTrendPoint = z.infer<typeof ScanTrendPointSchema>;

/** Response of `GET /api/scans/trends`: newest first. */
export const ScanTrendsResponseSchema = z.object({
  items: z.array(ScanTrendPointSchema).max(SCAN_TRENDS_MAX),
  /** True when the period has more scans than SCAN_TRENDS_MAX, so the oldest are left out. */
  truncated: z.boolean(),
});
export type ScanTrendsResponse = z.infer<typeof ScanTrendsResponseSchema>;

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

// --- Rank tracking (Milestone 5) -------------------------------------------------------------

/** Most keywords one user can track (protects the shared Serper credits). */
export const MAX_KEYWORDS_PER_USER = 3;

/** Longest keyword accepted, in characters. */
export const MAX_KEYWORD_TERM_LENGTH = 100;
/** Most ranking snapshots one history request returns (newest first). */
export const RANKING_HISTORY_MAX = 400;

const HOSTNAME_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/**
 * A bare hostname such as `example.com` or `blog.example.co.uk`: at least two labels of
 * letters, digits and hyphens, at most 253 characters. No scheme, path, port or user info,
 * so a pasted URL is rejected with a clear message rather than guessed at. Internationalized
 * names must be given in their ASCII (punycode, `xn--…`) form.
 */
function isBareHostname(value: string): boolean {
  if (value.length > 253) return false;
  const labels = value.split('.');
  return labels.length >= 2 && labels.every((label) => HOSTNAME_LABEL.test(label));
}

/** Body of `POST /api/keywords`. Values are normalized (trimmed, lowercased) on the way in. */
export const CreateKeywordRequestSchema = z.object({
  term: z
    .string({ error: 'term is required and must be a string' })
    .trim()
    .min(1, 'term is required')
    .max(MAX_KEYWORD_TERM_LENGTH, `term must be at most ${MAX_KEYWORD_TERM_LENGTH} characters`),
  targetDomain: z
    .string({ error: 'targetDomain is required and must be a string' })
    .trim()
    .toLowerCase()
    .transform((value) => value.replace(/\.$/, '')) // a trailing dot is the same host
    .refine(isBareHostname, 'targetDomain must be a bare hostname such as example.com'),
  country: z
    .string({ error: 'country must be a string' })
    .trim()
    .toLowerCase()
    .refine(isIsoCountryCode, 'country must be an ISO 3166-1 alpha-2 code such as us or gb')
    .default('us'),
});
export type CreateKeywordRequest = z.infer<typeof CreateKeywordRequestSchema>;

/**
 * Body of `PUT /api/keywords/:id/page`: the page to watch, or null to stop. The address is stored
 * in one spelling (lowercase host, no `#part`), so its scans can be found by it.
 */
export const LinkPageRequestSchema = z.object({
  url: PageUrlSchema.transform((value) => {
    const url = new URL(value);
    url.hash = '';
    return url.href;
  }).nullable(),
});
export type LinkPageRequest = z.infer<typeof LinkPageRequestSchema>;

/** A tracked keyword as the API returns it (no internal lease or ownership fields). */
export const KeywordSchema = z.object({
  id: IdSchema,
  term: z.string(),
  targetDomain: z.string(),
  country: z.string(),
  active: z.boolean(),
  createdAt: IsoDateSchema,
  /** When the next rank check is due. */
  nextCheckAt: IsoDateSchema,
  lastCheckedAt: IsoDateSchema.nullable(),
  /** Position in the top results at the last check, or null (not found, or not checked yet). */
  lastPosition: z.number().int().positive().nullable(),
  /** The page scanned once a day to find what changed on it, or null. */
  pageUrl: z.string().nullable(),
});
export type Keyword = z.infer<typeof KeywordSchema>;

/** Response of `GET /api/keywords`: oldest first. */
export const KeywordListResponseSchema = z.object({ items: z.array(KeywordSchema) });
export type KeywordListResponse = z.infer<typeof KeywordListResponseSchema>;

/** One rank check result. */
export const RankingSnapshotSchema = z.object({
  /** Start of the UTC check slot this result belongs to. */
  slotStart: IsoDateSchema,
  checkedAt: IsoDateSchema,
  /** Position in the top results, or null when the domain wasn't found there. */
  position: z.number().int().positive().nullable(),
  /** The ranking URL, or null when not found. */
  url: z.string().nullable(),
});
export type RankingSnapshot = z.infer<typeof RankingSnapshotSchema>;

/**
 * Query of `GET /api/keywords/:id/rankings`. `from` and `to` are optional ISO-8601 date-times
 * with an explicit timezone (`Z` or an offset such as `+05:30`), so there is no guessing
 * about local time. Both bounds are inclusive and apply to `checkedAt`; `from` must not be
 * after `to`.
 */
export const RankingHistoryQuerySchema = z
  .object({
    from: z.iso
      .datetime({ offset: true, error: 'from must be an ISO 8601 date-time with a timezone' })
      .optional(),
    to: z.iso
      .datetime({ offset: true, error: 'to must be an ISO 8601 date-time with a timezone' })
      .optional(),
  })
  .refine(({ from, to }) => !from || !to || Date.parse(from) <= Date.parse(to), {
    message: 'from must not be after to',
    path: ['from'],
  });
export type RankingHistoryQuery = z.infer<typeof RankingHistoryQuerySchema>;

/** Response of `GET /api/keywords/:id/rankings`: newest first, at most RANKING_HISTORY_MAX. */
export const RankingListResponseSchema = z.object({
  items: z.array(RankingSnapshotSchema).max(RANKING_HISTORY_MAX),
});
export type RankingListResponse = z.infer<typeof RankingListResponseSchema>;

// --- Changes to a watched page, and what the ranking did afterwards --------------------------

/** How far back the changes response goes, by when a change was first seen. */
export const CHANGES_DAYS = 90;

const PeriodSchema = z.object({ from: IsoDateSchema, to: IsoDateSchema });
/** A typical (median) position: x.5 between two places, null = not in the top 10. */
const TypicalPositionSchema = z.number().min(1).max(10).nullable();

/** See `Verdict` in verdict.ts. */
export const VerdictSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.enum(['improved', 'worsened', 'no-clear-change']),
    before: TypicalPositionSchema,
    after: TypicalPositionSchema,
    final: z.boolean(),
    compared: z.object({ before: PeriodSchema, after: PeriodSchema }),
  }),
  z.object({
    kind: z.literal('measuring'),
    days: z.number().int().nonnegative(),
    daysNeeded: z.number().int().positive(),
  }),
  z.object({ kind: z.literal('cant-tell'), reason: z.enum(CANT_TELL_REASONS) }),
]);

/** One change to a watched page: made after the scan at `since`, first seen at `seenAt`. */
export const JudgedChangeSchema = z.object({
  since: IsoDateSchema,
  seenAt: IsoDateSchema,
  changes: z
    .array(
      z.object({
        field: z.enum(PAGE_CHANGE_FIELDS),
        from: z.string().nullable(),
        to: z.string().nullable(),
      }),
    )
    .min(1),
  verdict: VerdictSchema,
  /**
   * How the user's other keywords moved over the same days. Context only: it never affects the
   * verdict, because at most two keywords are too few to prove anything.
   */
  otherKeywords: z.array(
    z.object({ term: z.string(), before: TypicalPositionSchema, after: TypicalPositionSchema }),
  ),
});
export type JudgedChange = z.infer<typeof JudgedChangeSchema>;

/** Response of `GET /api/keywords/:id/changes`: newest change first. */
export const ChangeListResponseSchema = z.object({
  /** The watched page; null when the keyword has none (then there are no changes either). */
  pageUrl: z.string().nullable(),
  /** The oldest and newest scans compared. Changes before the first one are unknown. */
  firstScanAt: IsoDateSchema.nullable(),
  lastScanAt: IsoDateSchema.nullable(),
  items: z.array(JudgedChangeSchema),
});
export type ChangeListResponse = z.infer<typeof ChangeListResponseSchema>;

/** Response of `GET` and `POST /api/keywords/:id/comparison`. */
export const ComparisonResponseSchema = z.object({
  /** Why a new comparison can't be made now; null when it can. */
  obstacle: z.enum(COMPARISON_OBSTACLES).nullable(),
  /** The latest comparison, which may be older than an obstacle. */
  comparison: z
    .object({
      comparedAt: IsoDateSchema,
      /** When the positions were checked. */
      rankedAt: IsoDateSchema,
      yours: OwnPageSchema,
      /** Best position first. */
      others: z.array(ComparedPageSchema),
      gaps: z.array(PageGapSchema),
    })
    .nullable(),
});
export type ComparisonResponse = z.infer<typeof ComparisonResponseSchema>;
export type Comparison = NonNullable<ComparisonResponse['comparison']>;
