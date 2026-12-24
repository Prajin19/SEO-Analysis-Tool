import { containsKeyword, type OwnTexts, type PageFacts, type UnreadableReason } from '@seo/shared';
import { findAppError } from '../lib/errors.js';
import type { SafeHttpClient } from '../net/safeHttp.js';
import { analyzeHeadings } from './analyzers/headings.js';
import { analyzeMetaDescription } from './analyzers/meta.js';
import { analyzeTitle } from './analyzers/title.js';
import { createAnalyzerContext } from './context.js';
import { fetchPage } from './fetchers/cheerioFetcher.js';
import { mayVisit } from './robots.js';
import type { AnalyzerContext, PageInput } from './types.js';

/**
 * Reads one page for a comparison: a lighter version of a scan, for pages that may belong to
 * someone else. One request per page (a scan also tests up to 25 links), and only facts are kept,
 * never the page's text. The exception is the title and main heading of the user's own page, so the
 * answer can quote what to change. All requests go through the SSRF-guarded client.
 *
 * A page that can't be read is an answer, not an error: the comparison goes on without it.
 */
export type PageReading =
  { facts: PageFacts; unreadable: null } | { facts: null; unreadable: UnreadableReason };

/** The user's own page also keeps the texts an answer quotes; null when it couldn't be read. */
export type OwnPageReading = PageReading & { texts: OwnTexts | null };

/** With fewer words than this, the text is probably added by JavaScript. */
const MIN_WORDS = 20;
/** Enough for any real page; keeps a page made to be huge from blocking the server. */
const MAX_TEXT_LENGTH = 300_000;
const MAX_TYPES = 10;

const unreadable = (reason: UnreadableReason): PageReading => ({
  facts: null,
  unreadable: reason,
});

/** The user's own page: read without asking robots.txt (see robots.ts). */
export async function readOwnPage(
  client: SafeHttpClient,
  url: string,
  term: string,
): Promise<OwnPageReading> {
  const page = await tryFetch(client, url);
  if (typeof page === 'string') return { ...unreadable(page), texts: null };
  const reading = factsOf(page, term);
  return { ...reading, texts: reading.facts && textsOf(page) };
}

/** Someone else's page: only if its site's robots.txt allows it. */
export async function readOtherPage(
  client: SafeHttpClient,
  url: string,
  term: string,
): Promise<PageReading> {
  if (!(await mayVisit(client, url))) return unreadable('not-allowed');
  const page = await tryFetch(client, url);
  if (typeof page === 'string') return unreadable(page);
  // After a redirect, the rules for the page we ended up on count too.
  if (page.finalUrl !== new URL(url).href && !(await mayVisit(client, page.finalUrl))) {
    return unreadable('not-allowed');
  }
  return factsOf(page, term);
}

async function tryFetch(
  client: SafeHttpClient,
  url: string,
): Promise<PageInput | UnreadableReason> {
  try {
    return await fetchPage(client, url);
  } catch (err) {
    const appError = findAppError(err);
    if (!appError) throw err; // a bug, not a property of the page
    return appError.code === 'NOT_HTML' ? 'not-a-page' : 'unreachable';
  }
}

function factsOf({ html, finalUrl, fetchInfo }: PageInput, term: string): PageReading {
  if (fetchInfo.status >= 400) return unreadable('refused');
  const context = createAnalyzerContext(html, finalUrl, fetchInfo.headers);
  const has = (text: string | null) => containsKeyword(text, term);
  const found = {
    keywordInTitle: has(analyzeTitle(context).text),
    keywordInHeading: analyzeHeadings(context).h1Texts.some(has),
    keywordInDescription: has(analyzeMetaDescription(context).text),
    structuredData: structuredDataTypes(context),
  };
  const text = visibleText(context);
  const words = countWords(text);
  if (words < MIN_WORDS) return unreadable('no-text');
  return { facts: { ...found, keywordInText: has(text), words }, unreadable: null };
}

function textsOf({ html, finalUrl }: PageInput): OwnTexts {
  const context = createAnalyzerContext(html, finalUrl);
  return {
    title: analyzeTitle(context).text || null,
    heading: analyzeHeadings(context).h1Texts.find((text) => text !== '') ?? null,
  };
}

/**
 * The body's text without code. It takes those elements out of the document, so read everything
 * else first. Pieces are joined with spaces, so that list items don't run together.
 */
function visibleText({ $ }: AnalyzerContext): string {
  $('script, style, noscript, template, svg').remove();
  return $('body')
    .find('*')
    .addBack()
    .contents()
    .toArray()
    .flatMap((node) => (node.type === 'text' ? [node.data] : []))
    .join(' ')
    .slice(0, MAX_TEXT_LENGTH);
}

/** Counts words in any language, including those written without spaces. */
function countWords(text: string): number {
  let words = 0;
  for (const { isWordLike } of new Intl.Segmenter('en', { granularity: 'word' }).segment(text)) {
    if (isWordLike) words++;
  }
  return words;
}

/** The types in the page's JSON-LD and microdata, such as `Product`, once each. */
function structuredDataTypes({ $ }: AnalyzerContext): string[] {
  const jsonLd = $('script[type="application/ld+json"]')
    .toArray()
    .flatMap((el) => jsonLdTypes($(el).text()));
  const microdata = $('[itemscope][itemtype]')
    .toArray()
    .flatMap((el) => ($(el).attr('itemtype') ?? '').trim().split(/\s+/));
  const names = [...jsonLd, ...microdata]
    .map((type) => type.replace(/^.*[/#:]/, '')) // https://schema.org/Product → Product
    .filter((name) => /^[A-Za-z][A-Za-z0-9]{0,59}$/.test(name)); // written by strangers
  return [...new Set(names)].slice(0, MAX_TYPES);
}

function jsonLdTypes(json: string): string[] {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return []; // broken JSON-LD is ignored by search engines too
  }
  const items = asArray(data).flatMap((item) =>
    isObject(item) && '@graph' in item ? [item, ...asArray(item['@graph'])] : [item],
  );
  return items
    .filter(isObject)
    .flatMap((item) => asArray(item['@type']))
    .filter((type) => typeof type === 'string');
}

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : [value]);
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;
