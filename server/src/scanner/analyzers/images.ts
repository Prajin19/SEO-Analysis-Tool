import type { ImageMetrics } from '@seo/shared';
import { normalizeText, truncateCodePoints } from '../../lib/text.js';
import { resolveHttpUrl } from '../context.js';
import { EXTRACTION_LIMITS } from '../thresholds.js';
import type { AnalyzerContext } from '../types.js';

/**
 * Measures `<img>` alt text, keeping three cases apart:
 * - **missing**: no alt attribute at all. Screen readers and search engines get no text.
 * - **empty**: `alt=""` (or whitespace only). An intentional marker for decorative images.
 * - **with alt**: non-empty alt text.
 */
export function analyzeImages({ $, baseUrl }: AnalyzerContext): ImageMetrics {
  let missingAlt = 0;
  let emptyAlt = 0;
  let withAlt = 0;
  const missingAltExamples: string[] = [];

  for (const el of $('img').toArray()) {
    const alt = $(el).attr('alt');
    if (alt === undefined) {
      missingAlt++;
      if (missingAltExamples.length < EXTRACTION_LIMITS.maxImageExamples) {
        missingAltExamples.push(describeSource($(el).attr('src'), baseUrl));
      }
    } else if (normalizeText(alt) === '') {
      emptyAlt++;
    } else {
      withAlt++;
    }
  }

  return {
    total: missingAlt + emptyAlt + withAlt,
    missingAlt,
    emptyAlt,
    withAlt,
    missingAltExamples,
  };
}

/** A readable identifier for an image: its resolved URL, its raw src, or "(no src)". */
function describeSource(src: string | undefined, baseUrl: URL): string {
  if (src === undefined || src.trim() === '') return '(no src)';
  const resolved = resolveHttpUrl(src, baseUrl);
  return truncateCodePoints(resolved ? resolved.href : src.trim(), EXTRACTION_LIMITS.maxUrlLength);
}
