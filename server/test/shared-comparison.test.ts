import { containsKeyword, findGaps, PageFactsSchema, type PageFacts } from '@seo/shared';
import { describe, expect, it } from 'vitest';

/** A page that has everything, unless overridden. */
const page = (overrides: Partial<PageFacts> = {}): PageFacts => ({
  keywordInTitle: true,
  keywordInHeading: true,
  keywordInDescription: true,
  keywordInText: true,
  structuredData: ['Product'],
  words: 900,
  ...overrides,
});

describe('containsKeyword', () => {
  it.each([
    ['the exact words', 'Running shoes for beginners', 'running shoes', true],
    ['the words in another order', 'Shoes made for running', 'running shoes', true],
    ['only some of the words', 'Shoes for everyone', 'running shoes', false],
    ['a word inside another word', 'Scarves and cards', 'car', false],
    ['words split by punctuation', 'Running-shoes | Shop', 'running shoes', true],
    ['a plural for a singular', 'The best running shoes', 'running shoe', true],
    ['a singular for a plural', 'Pick a running shoe', 'running shoes', true],
    ['a word that ends in ss', 'Dres code', 'dress code', false],
    ['accents typed without them', 'Café à Paris', 'cafe paris', true],
    ['full-width letters', 'ＳＥＯ tips', 'seo', true],
    ['Hindi, keeping its vowel signs', 'सबसे अच्छे जूते', 'जूते', true],
    ['a different Hindi word with the same consonants', 'जता', 'जूते', false],
    ['Japanese, which has no spaces', '初心者向けランニングシューズの選び方', 'シューズ', true],
    ['a Japanese word that isn’t there', '初心者向けの本', 'シューズ', false],
  ])('%s', (_case, text, term, expected) => {
    expect(containsKeyword(text, term)).toBe(expected);
  });

  it('finds nothing in a missing text, or for a term without letters or numbers', () => {
    expect(containsKeyword(null, 'shoes')).toBe(false);
    expect(containsKeyword('', 'shoes')).toBe(false);
    expect(containsKeyword('Anything', '!!!')).toBe(false);
  });
});

describe('findGaps', () => {
  it('lists what the other pages have and yours lacks, with the counts', () => {
    const yours = page({ keywordInHeading: false, structuredData: [] });
    expect(findGaps(yours, [page(), page(), page({ structuredData: [] })])).toEqual([
      { feature: 'keywordInHeading', have: 3, read: 3 },
      { feature: 'structuredData', have: 2, read: 3 },
    ]);
  });

  it('says nothing about what yours has, or what the others lack too', () => {
    expect(findGaps(page(), [page(), page()])).toEqual([]);
    const without = page({ keywordInDescription: false });
    expect(findGaps(without, [without, without, without])).toEqual([]);
  });

  it('needs most of the pages that could be read, and at least two', () => {
    const yours = page({ keywordInTitle: false });
    const lacks = page({ keywordInTitle: false });
    expect(findGaps(yours, [page(), lacks, lacks])).toEqual([]);
    expect(findGaps(yours, [page(), lacks])).toEqual([]);
    expect(findGaps(yours, [page()])).toEqual([]);
    expect(findGaps(yours, [])).toEqual([]);
    expect(findGaps(yours, [page(), page()])).toHaveLength(1);
  });

  it('never advises writing more words', () => {
    expect(findGaps(page({ words: 50 }), [page({ words: 3000 }), page({ words: 4000 })])).toEqual(
      [],
    );
  });
});

describe('PageFactsSchema', () => {
  it('accepts valid facts and refuses impossible ones', () => {
    expect(PageFactsSchema.parse(page())).toEqual(page());
    expect(PageFactsSchema.safeParse(page({ words: -1 })).success).toBe(false);
  });
});
