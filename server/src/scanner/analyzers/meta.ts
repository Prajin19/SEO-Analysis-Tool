import type { DocumentMetrics, MetaDescriptionMetrics, RobotsMetrics } from '@seo/shared';
import type { CheerioAPI } from 'cheerio';
import { codePointLength, normalizeText, truncateCodePoints } from '../../lib/text.js';
import { EXTRACTION_LIMITS } from '../thresholds.js';
import type { AnalyzerContext } from '../types.js';

/** Measures `<meta name="description">`: the first one's content and length, and how many exist. */
export function analyzeMetaDescription({ $ }: AnalyzerContext): MetaDescriptionMetrics {
  const descriptions = metaElementsNamed($, 'description');
  const first = descriptions[0];
  if (!first) return { text: null, length: 0, count: 0 };

  const text = normalizeText($(first).attr('content') ?? '');
  return {
    text: truncateCodePoints(text, EXTRACTION_LIMITS.maxTextLength),
    length: codePointLength(text),
    count: descriptions.length,
  };
}

/** Measures document-level signals: language, viewport, effective base URL, robots directives. */
export function analyzeDocument(ctx: AnalyzerContext): DocumentMetrics {
  const { $ } = ctx;
  const lang = $('html').attr('lang')?.trim() || null;

  const viewportEl = metaElementsNamed($, 'viewport')[0];
  const viewport = viewportEl ? normalizeText($(viewportEl).attr('content') ?? '') : null;

  return {
    lang: lang === null ? null : truncateCodePoints(lang, EXTRACTION_LIMITS.maxTextLength),
    viewport:
      viewport === null ? null : truncateCodePoints(viewport, EXTRACTION_LIMITS.maxTextLength),
    baseHref: ctx.hasBaseElement
      ? truncateCodePoints(ctx.baseUrl.href, EXTRACTION_LIMITS.maxUrlLength)
      : null,
    robots: analyzeRobots(ctx),
  };
}

/**
 * Collects robots directives that apply to Google: `<meta name="robots">`,
 * `<meta name="googlebot">`, and the `X-Robots-Tag` response header. Directives aimed only
 * at other crawlers (e.g. `<meta name="bingbot">`, or `X-Robots-Tag: otherbot: noindex`) are
 * ignored. `none` is equivalent to `noindex, nofollow`.
 */
function analyzeRobots({ $, headers }: AnalyzerContext): RobotsMetrics {
  const metaDirectives = [
    ...metaElementsNamed($, 'robots'),
    ...metaElementsNamed($, 'googlebot'),
  ].flatMap((el) => splitDirectives($(el).attr('content') ?? ''));

  const headerValue = headers['x-robots-tag'];
  const headerDirectives = headerValue ? parseRobotsHeader(headerValue) : [];

  const directives = [...new Set([...metaDirectives, ...headerDirectives])];
  const sources: RobotsMetrics['sources'] = [];
  if (metaDirectives.length > 0) sources.push('meta');
  if (headerDirectives.length > 0) sources.push('x-robots-tag');

  const saysNoindex = (list: string[]) => list.includes('noindex') || list.includes('none');
  const noindexSources: RobotsMetrics['sources'] = [];
  if (saysNoindex(metaDirectives)) noindexSources.push('meta');
  if (saysNoindex(headerDirectives)) noindexSources.push('x-robots-tag');

  return {
    noindex: noindexSources.length > 0,
    nofollow: directives.includes('nofollow') || directives.includes('none'),
    directives: directives
      .slice(0, EXTRACTION_LIMITS.maxRobotsDirectives)
      .map((d) => truncateCodePoints(d, EXTRACTION_LIMITS.maxTextLength)),
    sources,
    noindexSources,
  };
}

/** Directives whose own syntax contains a colon, so they aren't mistaken for a crawler prefix. */
const VALUE_DIRECTIVES = new Set([
  'max-snippet',
  'max-image-preview',
  'max-video-preview',
  'unavailable_after',
]);

/**
 * Parses an X-Robots-Tag header. A crawler prefix ("googlebot: noindex") applies to the
 * directives after it until the next prefix. Directives with no prefix apply to all crawlers.
 */
function parseRobotsHeader(value: string): string[] {
  const applicable: string[] = [];
  let agent: string | null = null;

  for (const rawPart of value.split(',')) {
    let part = rawPart.trim();
    if (part === '') continue;

    const prefix = /^([a-z0-9_-]+)\s*:\s*(.*)$/i.exec(part);
    const name = prefix?.[1]?.toLowerCase();
    if (prefix && name && !VALUE_DIRECTIVES.has(name)) {
      agent = name;
      part = (prefix[2] ?? '').trim();
      if (part === '') continue;
    }

    if (agent === null || agent === 'googlebot') applicable.push(part.toLowerCase());
  }
  return applicable;
}

function splitDirectives(content: string): string[] {
  return content
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter((d) => d !== '');
}

/** `<meta name="…">` elements whose name matches case-insensitively (HTML names aren't case-sensitive). */
function metaElementsNamed($: CheerioAPI, name: string) {
  return $('meta[name]')
    .toArray()
    .filter((el) => ($(el).attr('name') ?? '').trim().toLowerCase() === name);
}
