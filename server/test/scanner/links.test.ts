import { describe, expect, it } from 'vitest';
import { analyzeLinks } from '../../src/scanner/analyzers/links.js';
import { EXTRACTION_LIMITS } from '../../src/scanner/thresholds.js';
import { ctx, page } from './helpers.js';

describe('analyzeLinks', () => {
  it('classifies every kind of href', () => {
    const html = page(
      [
        '<a href="/about">relative internal</a>',
        '<a href="https://example.com/pricing">bare domain = internal (www ignored)</a>',
        '<a href="https://other.org/">external</a>',
        '<a href="https://blog.example.com/">other subdomain = external</a>',
        '<a href="#top">fragment</a>',
        '<a href="">empty</a>',
        '<a href="mailto:hi@example.com">mail</a>',
        '<a href="tel:+911234567890">phone</a>',
        '<a href="javascript:void(0)">js</a>',
        '<a href="http://[invalid">invalid</a>',
        '<a>no href (not counted)</a>',
      ].join(''),
    );
    expect(analyzeLinks(ctx(html))).toEqual({
      total: 10,
      internal: 2,
      external: 2,
      nofollow: 0,
      samePage: 2,
      nonHttp: 3,
      invalid: 1,
      candidates: [
        'https://www.example.com/about',
        'https://example.com/pricing',
        'https://other.org/',
        'https://blog.example.com/',
      ],
    });
  });

  it('reports a page without links', () => {
    expect(analyzeLinks(ctx(page('<p>none</p>')))).toMatchObject({ total: 0, candidates: [] });
  });

  it('resolves relative links against <base href>', () => {
    const html = page('<a href="guide">x</a>', '<base href="https://docs.other.org/v2/">');
    const result = analyzeLinks(ctx(html));
    expect(result).toMatchObject({ internal: 0, external: 1 });
    expect(result.candidates).toEqual(['https://docs.other.org/v2/guide']);
  });

  it('resolves ../ paths relative to the page URL', () => {
    expect(analyzeLinks(ctx(page('<a href="../contact">x</a>'))).candidates).toEqual([
      'https://www.example.com/contact',
    ]);
  });

  it('counts nofollow from the rel token list (case-insensitive)', () => {
    const html = page(
      '<a href="/a" rel="NoFollow">a</a><a href="/b" rel="sponsored nofollow">b</a><a href="/c" rel="nofollowx">c</a>',
    );
    expect(analyzeLinks(ctx(html)).nofollow).toBe(2);
  });

  it('removes fragments and de-duplicates candidates, keeping document order', () => {
    const html = page(
      '<a href="/a#one">1</a><a href="/b">2</a><a href="/a#two">3</a><a href="https://www.example.com/a">4</a>',
    );
    const result = analyzeLinks(ctx(html));
    expect(result.internal).toBe(4); // every link is counted…
    expect(result.candidates).toEqual([
      // …but each URL is checked once
      'https://www.example.com/a',
      'https://www.example.com/b',
    ]);
  });

  it('lists internal candidates before external ones', () => {
    const html = page('<a href="https://other.org/x">e</a><a href="/i">i</a>');
    expect(analyzeLinks(ctx(html)).candidates).toEqual([
      'https://www.example.com/i',
      'https://other.org/x',
    ]);
  });

  it('caps candidates at the configured limit but counts every link', () => {
    const many = Array.from({ length: 40 }, (_, i) => `<a href="/p${i}">${i}</a>`).join('');
    const result = analyzeLinks(ctx(page(many)));
    expect(result.internal).toBe(40);
    expect(result.candidates).toHaveLength(EXTRACTION_LIMITS.maxLinkCandidates);
    expect(result.candidates[0]).toBe('https://www.example.com/p0');
  });

  it('leaves overlong URLs out of candidates instead of truncating them', () => {
    const long = `/x?q=${'a'.repeat(EXTRACTION_LIMITS.maxUrlLength)}`;
    const result = analyzeLinks(ctx(page(`<a href="${long}">long</a><a href="/short">s</a>`)));
    expect(result.internal).toBe(2);
    expect(result.candidates).toEqual(['https://www.example.com/short']);
  });

  it('handles unusual characters in URLs (encoded consistently)', () => {
    const html = page('<a href="/café/日本 page">x</a>');
    expect(analyzeLinks(ctx(html)).candidates).toEqual([
      'https://www.example.com/caf%C3%A9/%E6%97%A5%E6%9C%AC%20page',
    ]);
  });
});
