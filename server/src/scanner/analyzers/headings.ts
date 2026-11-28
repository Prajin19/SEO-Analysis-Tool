import type { HeadingMetrics } from '@seo/shared';
import { normalizeText, truncateCodePoints } from '../../lib/text.js';
import { EXTRACTION_LIMITS } from '../thresholds.js';
import type { AnalyzerContext } from '../types.js';

/**
 * Measures heading structure: how many headings and H1s there are, the level sequence, level
 * skips, and empty headings.
 *
 * A "skip" is a level *increase* of more than one from the previous heading (h2 → h4).
 * Decreases (h4 → h2) are normal when a section ends. Starting at h2 isn't a skip either.
 */
export function analyzeHeadings({ $ }: AnalyzerContext): HeadingMetrics {
  // A selector list returns matches in document order.
  const headings = $('h1, h2, h3, h4, h5, h6').toArray();
  const levels = headings.map((el) => Number(el.tagName.slice(1)));

  const skips: HeadingMetrics['skips'] = [];
  for (let i = 1; i < levels.length; i++) {
    const from = levels[i - 1];
    const to = levels[i];
    if (from !== undefined && to !== undefined && to > from + 1) skips.push({ from, to });
  }

  const h1Texts: string[] = [];
  let emptyCount = 0;
  for (const el of headings) {
    const text = normalizeText($(el).text());
    const hasImageAlt = $(el)
      .find('img[alt]')
      .toArray()
      .some((img) => normalizeText($(img).attr('alt') ?? '') !== '');
    if (text === '' && !hasImageAlt) emptyCount++;

    if (el.tagName === 'h1' && h1Texts.length < EXTRACTION_LIMITS.maxH1Texts) {
      h1Texts.push(truncateCodePoints(text, EXTRACTION_LIMITS.maxTextLength));
    }
  }

  return {
    total: headings.length,
    h1Count: levels.filter((level) => level === 1).length,
    h1Texts,
    levels: levels.slice(0, EXTRACTION_LIMITS.maxHeadingLevels),
    skips: skips.slice(0, EXTRACTION_LIMITS.maxHeadingSkips),
    emptyCount,
  };
}
