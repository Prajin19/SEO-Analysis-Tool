import { describe, expect, it } from 'vitest';
import { analyzeHeadings } from '../../src/scanner/analyzers/headings.js';
import { EXTRACTION_LIMITS } from '../../src/scanner/thresholds.js';
import { ctx, page } from './helpers.js';

describe('analyzeHeadings', () => {
  it('measures a well-structured page', () => {
    const html = page('<h1>Main</h1><h2>Section</h2><h3>Sub</h3><h2>Another</h2>');
    expect(analyzeHeadings(ctx(html))).toEqual({
      total: 4,
      h1Count: 1,
      h1Texts: ['Main'],
      levels: [1, 2, 3, 2],
      skips: [],
      emptyCount: 0,
    });
  });

  it('reports a page without headings', () => {
    expect(analyzeHeadings(ctx(page('<p>Text only</p>')))).toEqual({
      total: 0,
      h1Count: 0,
      h1Texts: [],
      levels: [],
      skips: [],
      emptyCount: 0,
    });
  });

  it('counts multiple H1s', () => {
    const result = analyzeHeadings(ctx(page('<h1>One</h1><h1>Two</h1>')));
    expect(result.h1Count).toBe(2);
    expect(result.h1Texts).toEqual(['One', 'Two']);
  });

  it('detects level increases of more than one, but not decreases or a non-h1 start', () => {
    const html = page('<h2>Start</h2><h4>Skip</h4><h2>Back</h2><h3>Ok</h3><h6>Skip again</h6>');
    expect(analyzeHeadings(ctx(html)).skips).toEqual([
      { from: 2, to: 4 },
      { from: 3, to: 6 },
    ]);
  });

  it('keeps headings in document order even when nested', () => {
    const html = page('<section><h2>A</h2><div><h3>B</h3></div></section><h1>C</h1>');
    expect(analyzeHeadings(ctx(html)).levels).toEqual([2, 3, 1]);
  });

  it('counts empty headings, but not headings whose only content is an image with alt text', () => {
    const html = page(
      '<h1>  </h1><h2><img src="logo.png" alt="Company logo"></h2><h3><img src="x.png" alt=""></h3>',
    );
    expect(analyzeHeadings(ctx(html)).emptyCount).toBe(2);
  });

  it('normalizes heading text including nested markup', () => {
    const html = page('<h1>Best <em>SEO</em>\n   tools</h1>');
    expect(analyzeHeadings(ctx(html)).h1Texts).toEqual(['Best SEO tools']);
  });

  it('caps h1Texts and levels but counts everything', () => {
    const many = '<h1>x</h1>'.repeat(EXTRACTION_LIMITS.maxHeadingLevels + 10);
    const result = analyzeHeadings(ctx(page(many)));
    expect(result.total).toBe(EXTRACTION_LIMITS.maxHeadingLevels + 10);
    expect(result.h1Count).toBe(EXTRACTION_LIMITS.maxHeadingLevels + 10);
    expect(result.h1Texts).toHaveLength(EXTRACTION_LIMITS.maxH1Texts);
    expect(result.levels).toHaveLength(EXTRACTION_LIMITS.maxHeadingLevels);
  });

  it('caps skips', () => {
    const many = '<h1>a</h1><h3>b</h3>'.repeat(EXTRACTION_LIMITS.maxHeadingSkips + 5);
    expect(analyzeHeadings(ctx(page(many))).skips).toHaveLength(EXTRACTION_LIMITS.maxHeadingSkips);
  });
});
