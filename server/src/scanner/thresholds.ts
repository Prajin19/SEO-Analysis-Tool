import { METRIC_LIMITS } from '@seo/shared';

/**
 * Extraction limits used by the analyzers. They are defined next to the schemas in
 * `@seo/shared`, so analyzer output and schema validation can never disagree.
 */
export const EXTRACTION_LIMITS = METRIC_LIMITS;

/**
 * Common SEO **recommendations**, not Google ranking rules. Google publishes no required
 * title or description lengths, and it may rewrite snippets regardless. These ranges roughly
 * reflect how much text search results show before truncating, which really depends on pixel
 * width, not character count.
 *
 * Milestone 1 analyzers only *measure* (e.g. title length) and never apply these values.
 * Comparing measurements with recommendations is a separate, later step, which keeps
 * measurement and interpretation apart.
 */
export const SEO_RECOMMENDATIONS = {
  /** Recommended title length, in Unicode code points. */
  titleLength: { min: 30, max: 60 },
  /** Recommended meta description length, in Unicode code points. */
  metaDescriptionLength: { min: 70, max: 160 },
} as const;
