import { describe, expect, it } from 'vitest';
import { analyzeTitle } from '../../src/scanner/analyzers/title.js';
import { EXTRACTION_LIMITS } from '../../src/scanner/thresholds.js';
import { ctx, page } from './helpers.js';

describe('analyzeTitle', () => {
  it('measures a normal title', () => {
    expect(analyzeTitle(ctx(page('', '<title>Hello SEO</title>')))).toEqual({
      text: 'Hello SEO',
      length: 9,
      count: 1,
    });
  });

  it('reports a missing title as null with count 0', () => {
    expect(analyzeTitle(ctx(page('<p>No title</p>')))).toEqual({ text: null, length: 0, count: 0 });
  });

  it('reports an empty title as empty text, not missing', () => {
    expect(analyzeTitle(ctx(page('', '<title>   </title>')))).toEqual({
      text: '',
      length: 0,
      count: 1,
    });
  });

  it('counts duplicate titles and measures the first', () => {
    const result = analyzeTitle(ctx(page('', '<title>First</title><title>Second one</title>')));
    expect(result).toEqual({ text: 'First', length: 5, count: 2 });
  });

  it('normalizes whitespace and newlines inside the title', () => {
    const result = analyzeTitle(ctx(page('', '<title>\n  Best   SEO\n\ttips  </title>')));
    expect(result.text).toBe('Best SEO tips');
    expect(result.length).toBe(13);
  });

  it('decodes HTML entities', () => {
    expect(analyzeTitle(ctx(page('', '<title>Tom &amp; Jerry &mdash; Home</title>'))).text).toBe(
      'Tom & Jerry — Home',
    );
  });

  it('counts emoji and Indic scripts in code points', () => {
    expect(analyzeTitle(ctx(page('', '<title>SEO 😀</title>'))).length).toBe(5);
    expect(analyzeTitle(ctx(page('', '<title>தமிழ் SEO</title>'))).length).toBe(9);
  });

  it('ignores <title> inside inline SVG (an SVG tooltip, not the page title)', () => {
    const html = page('<svg><title>Icon tooltip</title></svg>', '<title>Real title</title>');
    expect(analyzeTitle(ctx(html))).toEqual({ text: 'Real title', length: 10, count: 1 });
  });

  it('handles uppercase tags', () => {
    expect(analyzeTitle(ctx('<HTML><HEAD><TITLE>Upper</TITLE></HEAD></HTML>')).text).toBe('Upper');
  });

  it('truncates stored text but measures the full length', () => {
    const long = 'a'.repeat(EXTRACTION_LIMITS.maxTextLength + 50);
    const result = analyzeTitle(ctx(page('', `<title>${long}</title>`)));
    expect(result.length).toBe(EXTRACTION_LIMITS.maxTextLength + 50);
    expect(result.text).toHaveLength(EXTRACTION_LIMITS.maxTextLength);
  });
});
