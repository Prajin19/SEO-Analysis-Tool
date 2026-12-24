import { describe, expect, it } from 'vitest';
import { analyzeDocument, analyzeMetaDescription } from '../../src/scanner/analyzers/meta.js';
import { ctx, page } from './helpers.js';

describe('analyzeMetaDescription', () => {
  it('measures the description content', () => {
    const html = page('', '<meta name="description" content="  A short\n description. ">');
    expect(analyzeMetaDescription(ctx(html))).toEqual({
      text: 'A short description.',
      length: 20,
      count: 1,
    });
  });

  it('reports a missing description as null', () => {
    expect(analyzeMetaDescription(ctx(page('')))).toEqual({ text: null, length: 0, count: 0 });
  });

  it('treats a description without content as empty text', () => {
    expect(analyzeMetaDescription(ctx(page('', '<meta name="description">')))).toEqual({
      text: '',
      length: 0,
      count: 1,
    });
  });

  it('matches the name case-insensitively and counts duplicates', () => {
    const html = page(
      '',
      '<meta name="Description" content="First"><meta name="DESCRIPTION" content="Second">',
    );
    expect(analyzeMetaDescription(ctx(html))).toEqual({ text: 'First', length: 5, count: 2 });
  });

  it('does not confuse og:description (property=) with the meta description', () => {
    const html = page('', '<meta property="og:description" content="Open Graph">');
    expect(analyzeMetaDescription(ctx(html)).count).toBe(0);
  });
});

describe('analyzeDocument', () => {
  it('reads lang and viewport', () => {
    const html =
      '<html lang=" en-IN "><head><meta name="viewport" content="width=device-width, initial-scale=1"></head></html>';
    const result = analyzeDocument(ctx(html));
    expect(result.lang).toBe('en-IN');
    expect(result.viewport).toBe('width=device-width, initial-scale=1');
  });

  it('reports missing or empty lang and missing viewport as null', () => {
    expect(analyzeDocument(ctx(page('')))).toMatchObject({ lang: null, viewport: null });
    expect(analyzeDocument(ctx('<html lang=""><body></body></html>')).lang).toBeNull();
  });

  it('reports the effective <base href>, or null without one', () => {
    expect(analyzeDocument(ctx(page('', '<base href="/docs/">'))).baseHref).toBe(
      'https://www.example.com/docs/',
    );
    expect(analyzeDocument(ctx(page(''))).baseHref).toBeNull();
  });

  describe('robots', () => {
    it('has no directives by default', () => {
      expect(analyzeDocument(ctx(page(''))).robots).toEqual({
        noindex: false,
        nofollow: false,
        directives: [],
        sources: [],
        noindexSources: [],
      });
    });

    it('reads <meta name="robots">, lowercased and trimmed', () => {
      const html = page('', '<meta name="robots" content=" NoIndex , follow ">');
      expect(analyzeDocument(ctx(html)).robots).toEqual({
        noindex: true,
        nofollow: false,
        directives: ['noindex', 'follow'],
        sources: ['meta'],
        noindexSources: ['meta'],
      });
    });

    it('treats "none" as noindex + nofollow', () => {
      const robots = analyzeDocument(ctx(page('', '<meta name="robots" content="none">'))).robots;
      expect(robots).toMatchObject({ noindex: true, nofollow: true });
    });

    it('includes googlebot but ignores other crawlers', () => {
      const html = page(
        '',
        '<meta name="googlebot" content="nofollow"><meta name="bingbot" content="noindex">',
      );
      expect(analyzeDocument(ctx(html)).robots).toMatchObject({
        noindex: false,
        nofollow: true,
        directives: ['nofollow'],
      });
    });

    it('reads the X-Robots-Tag header', () => {
      const robots = analyzeDocument(
        ctx(page(''), undefined, { 'x-robots-tag': 'noindex, max-snippet:-1' }),
      ).robots;
      expect(robots).toEqual({
        noindex: true,
        nofollow: false,
        directives: ['noindex', 'max-snippet:-1'],
        sources: ['x-robots-tag'],
        noindexSources: ['x-robots-tag'],
      });
    });

    it('tells a header’s noindex from a tag that allows indexing', () => {
      const html = page('', '<meta name="robots" content="index, follow">');
      expect(
        analyzeDocument(ctx(html, undefined, { 'x-robots-tag': 'noindex' })).robots,
      ).toMatchObject({
        noindex: true,
        sources: ['meta', 'x-robots-tag'],
        noindexSources: ['x-robots-tag'],
      });
    });

    it('applies crawler prefixes in X-Robots-Tag', () => {
      const header = 'otherbot: noindex, nofollow, googlebot: noarchive';
      const robots = analyzeDocument(ctx(page(''), undefined, { 'x-robots-tag': header })).robots;
      expect(robots).toMatchObject({ noindex: false, nofollow: false, directives: ['noarchive'] });
    });

    it('combines and de-duplicates meta and header directives', () => {
      const robots = analyzeDocument(
        ctx(page('', '<meta name="robots" content="noindex">'), undefined, {
          'x-robots-tag': 'noindex, nofollow',
        }),
      ).robots;
      expect(robots).toEqual({
        noindex: true,
        nofollow: true,
        directives: ['noindex', 'nofollow'],
        sources: ['meta', 'x-robots-tag'],
        noindexSources: ['meta', 'x-robots-tag'],
      });
    });
  });
});
