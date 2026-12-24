import { z } from 'zod';

/**
 * Deterministic on-page SEO **measurements** for one page.
 *
 * These schemas describe facts extracted from HTML (and, for `fetchPerf`, from the HTTP fetch).
 * They deliberately contain no judgements such as "too long" or "error": interpretation against
 * recommendations happens in a later, separate step. That keeps measurement and interpretation
 * apart, which is the core design principle of this project.
 *
 * Shared between server (validation before storing) and client (typed rendering).
 */

/**
 * Upper bounds for every extracted list and stored text, so one huge page can't produce a
 * huge document. The analyzers truncate to these limits, and the schemas enforce the list
 * limits.
 */
export const METRIC_LIMITS = {
  /** Max code points kept for a stored text value. Lengths are always measured on the full text. */
  maxTextLength: 1000,
  /** Max code points kept for a stored URL. */
  maxUrlLength: 2048,
  maxH1Texts: 5,
  maxHeadingLevels: 100,
  maxHeadingSkips: 20,
  maxImageExamples: 10,
  maxLinkCandidates: 25,
  maxRobotsDirectives: 20,
} as const;

const count = z.number().int().nonnegative();

/** A `<title>` element or a meta description: the first occurrence's text plus how many exist. */
const TextElementMetricsSchema = z.object({
  /** Whitespace-normalized (NFC) text of the first element; null when the element is absent. */
  text: z.string().nullable(),
  /** Length of the full normalized text in Unicode code points (0 when absent). */
  length: count,
  /** Number of matching elements on the page (duplicates are meaningful). */
  count,
});

export const TitleMetricsSchema = TextElementMetricsSchema;
export type TitleMetrics = z.infer<typeof TitleMetricsSchema>;

export const MetaDescriptionMetricsSchema = TextElementMetricsSchema;
export type MetaDescriptionMetrics = z.infer<typeof MetaDescriptionMetricsSchema>;

export const RobotsMetricsSchema = z.object({
  /** True if any directive that applies to all crawlers or to Googlebot says noindex (or none). */
  noindex: z.boolean(),
  /** True if any applicable directive says nofollow (or none). */
  nofollow: z.boolean(),
  /** Applicable directives, lowercased and de-duplicated, in order of appearance. */
  directives: z.array(z.string()).max(METRIC_LIMITS.maxRobotsDirectives),
  /** Where the applicable directives came from. */
  sources: z.array(z.enum(['meta', 'x-robots-tag'])),
  /** Which of them say noindex. Scans stored before this was measured lack the field. */
  noindexSources: z.array(z.enum(['meta', 'x-robots-tag'])).optional(),
});
export type RobotsMetrics = z.infer<typeof RobotsMetricsSchema>;

export const DocumentMetricsSchema = z.object({
  /** `<html lang>` value, trimmed; null when missing or empty. */
  lang: z.string().nullable(),
  /** `<meta name="viewport">` content, normalized; null when missing. */
  viewport: z.string().nullable(),
  /** Effective `<base href>` (absolute), or null when the document has no usable `<base>`. */
  baseHref: z.string().nullable(),
  robots: RobotsMetricsSchema,
});
export type DocumentMetrics = z.infer<typeof DocumentMetricsSchema>;

export const HeadingMetricsSchema = z.object({
  /** Total number of h1–h6 elements. */
  total: count,
  h1Count: count,
  /** Normalized text of the first H1 elements (capped). */
  h1Texts: z.array(z.string()).max(METRIC_LIMITS.maxH1Texts),
  /** Heading levels (1–6) in document order (capped). */
  levels: z.array(z.number().int().min(1).max(6)).max(METRIC_LIMITS.maxHeadingLevels),
  /** Places where the level increases by more than one, e.g. h2 → h4 (capped). */
  skips: z
    .array(z.object({ from: z.number().int().min(1).max(6), to: z.number().int().min(1).max(6) }))
    .max(METRIC_LIMITS.maxHeadingSkips),
  /** Headings with no text and no image alt text. */
  emptyCount: count,
});
export type HeadingMetrics = z.infer<typeof HeadingMetricsSchema>;

export const CanonicalMetricsSchema = z.object({
  /** Number of `<link rel="canonical">` elements. */
  count,
  /** Raw href of the first canonical link; null when absent. */
  href: z.string().nullable(),
  /** href resolved against the document base URL; null when absent or not a valid URL. */
  resolved: z.string().nullable(),
  /** Whether the raw href is itself an absolute URL; null when absent. */
  isAbsolute: z.boolean().nullable(),
  /** Whether the resolved URL has the same host as the page; null when unresolvable. */
  sameHost: z.boolean().nullable(),
});
export type CanonicalMetrics = z.infer<typeof CanonicalMetricsSchema>;

export const ImageMetricsSchema = z.object({
  total: count,
  /** `<img>` elements with **no** alt attribute at all. */
  missingAlt: count,
  /** `<img>` elements with an intentionally empty alt (`alt=""`), i.e. decorative images. */
  emptyAlt: count,
  /** `<img>` elements with non-empty alt text. */
  withAlt: count,
  /** Resolved src of images with no alt attribute (capped). */
  missingAltExamples: z.array(z.string()).max(METRIC_LIMITS.maxImageExamples),
});
export type ImageMetrics = z.infer<typeof ImageMetricsSchema>;

export const LinkMetricsSchema = z.object({
  /** Number of `<a href>` elements. */
  total: count,
  /** http(s) links whose host matches the page host (ignoring a leading "www."). */
  internal: count,
  /** http(s) links to any other host. */
  external: count,
  /** http(s) links whose rel contains "nofollow". */
  nofollow: count,
  /** Links to the current page only: empty href or fragment-only ("#section"). */
  samePage: count,
  /** Non-http(s) schemes: mailto:, tel:, javascript:, data:, … */
  nonHttp: count,
  /** hrefs that can't be parsed as a URL. */
  invalid: count,
  /**
   * Unique http(s) URLs (fragment removed) for the broken-link check in a later milestone.
   * Internal links first, then external, each in document order (capped).
   */
  candidates: z.array(z.string()).max(METRIC_LIMITS.maxLinkCandidates),
});
export type LinkMetrics = z.infer<typeof LinkMetricsSchema>;

/**
 * Basic page-fetch performance, measured from our server when downloading the HTML.
 * These are NOT Core Web Vitals (LCP/INP/CLS) and don't represent what users experience.
 */
export const FetchPerfMetricsSchema = z.object({
  status: z.number().int().min(100).max(599),
  ttfbMs: count,
  totalMs: count,
  htmlBytes: count,
  redirects: count,
});
export type FetchPerfMetrics = z.infer<typeof FetchPerfMetricsSchema>;

export const ScanMetricsSchema = z.object({
  /** Final URL of the analyzed page (after redirects). */
  url: z.string(),
  title: TitleMetricsSchema,
  metaDescription: MetaDescriptionMetricsSchema,
  document: DocumentMetricsSchema,
  headings: HeadingMetricsSchema,
  canonical: CanonicalMetricsSchema,
  images: ImageMetricsSchema,
  links: LinkMetricsSchema,
  fetchPerf: FetchPerfMetricsSchema,
});
export type ScanMetrics = z.infer<typeof ScanMetricsSchema>;

/**
 * Why a link couldn't be confirmed working or broken. These are deliberately NOT counted as
 * broken, to avoid false positives:
 * - HTTP_STATUS: 401/403 (auth or bot protection), 429 (rate limited), 5xx (often temporary),
 *   or another unexpected status; the status is recorded
 * - TIMEOUT, NETWORK_ERROR (DNS or connection failure, possibly a blip on our side)
 * - BLOCKED: the target or a redirect points to a non-public address (SSRF policy)
 * - TOO_MANY_REDIRECTS
 */
export const UnverifiedReasonSchema = z.enum([
  'HTTP_STATUS',
  'TIMEOUT',
  'NETWORK_ERROR',
  'BLOCKED',
  'TOO_MANY_REDIRECTS',
]);
export type UnverifiedReason = z.infer<typeof UnverifiedReasonSchema>;

const linkList = <T extends z.ZodType>(item: T) =>
  z.array(item).max(METRIC_LIMITS.maxLinkCandidates);

/**
 * Results of checking `links.candidates`. Every checked link lands in exactly one category:
 * `ok` (2xx/3xx, no redirect), `redirected` (reached after redirects), `broken` (confirmed
 * 404/410 only), or `unverified`.
 */
export const LinkCheckResultsSchema = z
  .object({
    checked: count,
    ok: count,
    broken: linkList(
      z.object({ url: z.string(), status: z.union([z.literal(404), z.literal(410)]) }),
    ),
    redirected: linkList(
      z.object({ url: z.string(), finalUrl: z.string(), status: z.number().int() }),
    ),
    unverified: linkList(
      z.object({
        url: z.string(),
        reason: UnverifiedReasonSchema,
        status: z.number().int().nullable(),
      }),
    ),
  })
  .refine((r) => r.checked === r.ok + r.broken.length + r.redirected.length + r.unverified.length, {
    message: 'Every checked link must be in exactly one category',
  });
export type LinkCheckResults = z.infer<typeof LinkCheckResultsSchema>;

/** A complete scan: the deterministic page measurements plus the link-check results. */
export const ScanResultSchema = ScanMetricsSchema.extend({ linkChecks: LinkCheckResultsSchema });
export type ScanResult = z.infer<typeof ScanResultSchema>;
