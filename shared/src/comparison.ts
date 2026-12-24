import { z } from 'zod';

/**
 * "Why are they above me?": what the pages ranking above a page have that it lacks.
 *
 * The answer is a list of **differences, not reasons**: links from other sites and reputation
 * matter too, and aren't measured here. Pure and deterministic, so the same pages always give the
 * same answer.
 */

/** What is kept from a page: facts about it, never its text (but see `OwnTextsSchema`). */
export const PageFactsSchema = z.object({
  keywordInTitle: z.boolean(),
  /** In any of the page's H1 headings. */
  keywordInHeading: z.boolean(),
  keywordInDescription: z.boolean(),
  keywordInText: z.boolean(),
  /** Types of structured data on the page, such as `Product`. */
  structuredData: z.array(z.string()),
  words: z.number().int().min(0),
});
export type PageFacts = z.infer<typeof PageFactsSchema>;

export const UNREADABLE_REASONS = [
  /** The site's robots.txt asks automated visitors to stay away. */
  'not-allowed',
  /** The site answered with an error, as many do to automated visitors. */
  'refused',
  /** Not an HTML page, such as a PDF. */
  'not-a-page',
  /** Almost no text in the HTML: probably built with JavaScript, which isn't run. */
  'no-text',
  /** No usable answer: too slow, too large, or no connection. */
  'unreachable',
] as const;
export type UnreadableReason = (typeof UNREADABLE_REASONS)[number];

/** One page of a comparison: either its facts, or why it couldn't be read. */
export const ComparedPageSchema = z.object({
  /** Its place in the search results; null when outside the top 10. */
  position: z.number().int().min(1).nullable(),
  url: z.string(),
  facts: PageFactsSchema.nullable(),
  unreadable: z.enum(UNREADABLE_REASONS).nullable(),
});
export type ComparedPage = z.infer<typeof ComparedPageSchema>;

/** Texts of the user's own page, quoted next to what it lacks. Never kept for other people's. */
export const OwnTextsSchema = z.object({
  title: z.string().nullable(),
  /** The first main heading (H1) with text. */
  heading: z.string().nullable(),
});
export type OwnTexts = z.infer<typeof OwnTextsSchema>;

export const OwnPageSchema = ComparedPageSchema.extend({ texts: OwnTextsSchema.nullable() });
export type OwnPage = z.infer<typeof OwnPageSchema>;

/** Why a keyword can't be compared now. */
export const COMPARISON_OBSTACLES = [
  /** No check yet, or none since the app began to keep the pages above. */
  'not-checked',
  'at-the-top',
  /** The check found no page above that could be visited. */
  'nothing-found',
  /** Outside the top 10, and no watched page to compare instead. */
  'no-page',
] as const;
export type ComparisonObstacle = (typeof COMPARISON_OBSTACLES)[number];

/** Scripts written without spaces between words, where a keyword can only be found as a whole. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/**
 * Lowercase, one form for look-alike characters (NFKC), and without Latin accents. Vowel signs of
 * other scripts, such as Hindi, are also combining marks but change the word, so they stay.
 */
function normalize(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .normalize('NFD')
    .replace(/(\p{Script=Latin})[\u0300-\u036f]+/gu, '$1')
    .normalize('NFC');
}

/** Drops a plural "s", so that "shoe" and "shoes" match. Rough, but the same on both sides. */
const singular = (word: string) =>
  /[^s]s$/.test(word) && word.length > 3 ? word.slice(0, -1) : word;

function wordsOf(normalized: string): string[] {
  return (normalized.match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).map(singular);
}

/**
 * Whether a text contains every word of the keyword, in any order. Search engines understand more
 * than this (synonyms, for example), so "no" means "not in these words".
 */
export function containsKeyword(text: string | null, term: string): boolean {
  if (text === null) return false;
  const [haystack, needle] = [normalize(text), normalize(term).trim()];
  if (UNSPACED.test(needle)) return haystack.includes(needle);
  const wanted = wordsOf(needle);
  const present = new Set(wordsOf(haystack));
  return wanted.length > 0 && wanted.every((word) => present.has(word));
}

/** Most important first. Without `words`: a longer page isn't better by itself. */
export const GAP_FEATURES = [
  'keywordInTitle',
  'keywordInHeading',
  'keywordInDescription',
  'keywordInText',
  'structuredData',
] as const satisfies (keyof PageFacts)[];

export const PageGapSchema = z.object({
  feature: z.enum(GAP_FEATURES),
  /** How many of the other pages have it, out of those that could be read. */
  have: z.number().int().min(0),
  read: z.number().int().min(0),
});
export type PageGap = z.infer<typeof PageGapSchema>;

/** One page's habit isn't a pattern. */
export const MIN_PAGES_FOR_GAP = 2;

const has = (page: PageFacts, feature: PageGap['feature']): boolean =>
  feature === 'structuredData' ? page.structuredData.length > 0 : page[feature];

/** What yours lacks, although at least two and more than half of the other pages have it. */
export function findGaps(yours: PageFacts, others: PageFacts[]): PageGap[] {
  return GAP_FEATURES.filter((feature) => !has(yours, feature))
    .map((feature) => ({
      feature,
      have: others.filter((page) => has(page, feature)).length,
      read: others.length,
    }))
    .filter(({ have, read }) => have >= MIN_PAGES_FOR_GAP && have > read / 2);
}
