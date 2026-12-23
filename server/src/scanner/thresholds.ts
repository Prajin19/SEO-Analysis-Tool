import { METRIC_LIMITS } from '@seo/shared';

/**
 * Extraction limits used by the analyzers. They are defined next to the schemas in
 * `@seo/shared`, so analyzer output and schema validation can never disagree.
 */
export const EXTRACTION_LIMITS = METRIC_LIMITS;

/**
 * Common SEO **recommendations** (title 30–60, meta description 70–160 code points), not
 * Google ranking rules. They now live in `@seo/shared` next to the pass/warn/fail checks that
 * apply them (`evaluateScan`), so the server and the web client use the same values. The
 * analyzers still only *measure*: interpretation stays a separate step.
 */
export { SEO_RECOMMENDATIONS } from '@seo/shared';
