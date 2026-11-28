import { describe, expect, it } from 'vitest';
import { analyzeImages } from '../../src/scanner/analyzers/images.js';
import { EXTRACTION_LIMITS } from '../../src/scanner/thresholds.js';
import { ctx, page } from './helpers.js';

describe('analyzeImages', () => {
  it('distinguishes missing alt, empty alt and alt text', () => {
    const html = page(
      '<img src="/a.png" alt="A chart">' +
        '<img src="/b.png" alt="">' + // decorative, intentionally empty
        '<img src="/c.png" alt>' + // attribute without value = empty
        '<img src="/d.png" alt="   ">' + // whitespace only = empty
        '<img src="/e.png">', // no alt attribute at all
    );
    expect(analyzeImages(ctx(html))).toEqual({
      total: 5,
      missingAlt: 1,
      emptyAlt: 3,
      withAlt: 1,
      missingAltExamples: ['https://www.example.com/e.png'],
    });
  });

  it('reports a page without images', () => {
    expect(analyzeImages(ctx(page('<p>No images</p>')))).toEqual({
      total: 0,
      missingAlt: 0,
      emptyAlt: 0,
      withAlt: 0,
      missingAltExamples: [],
    });
  });

  it('resolves example sources against <base href> and handles missing src', () => {
    const html = page('<img src="pic.jpg"><img>', '<base href="https://cdn.example.org/img/">');
    expect(analyzeImages(ctx(html)).missingAltExamples).toEqual([
      'https://cdn.example.org/img/pic.jpg',
      '(no src)',
    ]);
  });

  it('keeps non-http sources (e.g. data: URIs) as raw, truncated text', () => {
    const dataUri = `data:image/png;base64,${'A'.repeat(EXTRACTION_LIMITS.maxUrlLength)}`;
    const [example] = analyzeImages(ctx(page(`<img src="${dataUri}">`))).missingAltExamples;
    expect(example?.startsWith('data:image/png')).toBe(true);
    expect(example).toHaveLength(EXTRACTION_LIMITS.maxUrlLength);
  });

  it('caps examples but counts every image', () => {
    const many = '<img src="/x.png">'.repeat(EXTRACTION_LIMITS.maxImageExamples + 5);
    const result = analyzeImages(ctx(page(many)));
    expect(result.missingAlt).toBe(EXTRACTION_LIMITS.maxImageExamples + 5);
    expect(result.missingAltExamples).toHaveLength(EXTRACTION_LIMITS.maxImageExamples);
  });
});
