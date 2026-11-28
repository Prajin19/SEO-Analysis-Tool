import { describe, expect, it } from 'vitest';
import { codePointLength, normalizeText, truncateCodePoints } from '../../src/lib/text.js';

describe('normalizeText', () => {
  it('collapses all whitespace runs (including newlines, tabs and NBSP) and trims', () => {
    expect(normalizeText('  Hello\n\t  world  again  ')).toBe('Hello world again');
  });

  it('applies NFC so composed and decomposed characters become identical', () => {
    const decomposed = 'Café'; // "e" + combining acute accent
    expect(normalizeText(decomposed)).toBe('Café');
  });

  it('returns an empty string for whitespace-only input', () => {
    expect(normalizeText(' \n\t ')).toBe('');
  });
});

describe('codePointLength', () => {
  it.each([
    ['plain ASCII', 'Hello', 5],
    ['emoji (surrogate pair) counts as 1', '😀', 1],
    ['emoji inside text', 'SEO 😀 tips', 10],
    ['Tamil text', 'தமிழ்', 5],
    ['Hindi text', 'हिन्दी', 6],
    ['empty string', '', 0],
  ])('%s', (_label, input, expected) => {
    expect(codePointLength(input)).toBe(expected);
  });

  it('counts composed and decomposed forms the same after normalization', () => {
    expect(codePointLength(normalizeText('Café'))).toBe(codePointLength('Café'));
  });
});

describe('truncateCodePoints', () => {
  it('leaves short strings unchanged', () => {
    expect(truncateCodePoints('abc', 5)).toBe('abc');
  });

  it('cuts at a code-point boundary and never splits an emoji', () => {
    expect(truncateCodePoints('ab😀cd', 3)).toBe('ab😀');
  });
});
