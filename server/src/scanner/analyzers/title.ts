import type { TitleMetrics } from '@seo/shared';
import { codePointLength, normalizeText, truncateCodePoints } from '../../lib/text.js';
import { EXTRACTION_LIMITS } from '../thresholds.js';
import type { AnalyzerContext } from '../types.js';

/**
 * Measures the document `<title>`: the first title's text and length, plus how many title
 * elements exist. A `<title>` inside inline SVG is an SVG tooltip, not the page title, so it
 * is excluded.
 */
export function analyzeTitle({ $ }: AnalyzerContext): TitleMetrics {
  const titles = $('title')
    .toArray()
    .filter((el) => $(el).closest('svg').length === 0);

  const first = titles[0];
  if (!first) return { text: null, length: 0, count: 0 };

  const text = normalizeText($(first).text());
  return {
    text: truncateCodePoints(text, EXTRACTION_LIMITS.maxTextLength),
    length: codePointLength(text),
    count: titles.length,
  };
}
