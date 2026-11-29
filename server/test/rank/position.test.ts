import { describe, expect, it } from 'vitest';
import { findPosition, hostMatchesDomain, normalizeDomain } from '../../src/rank/position.js';
import type { OrganicResult } from '../../src/rank/serperClient.js';

const results = (...links: string[]): OrganicResult[] =>
  links.map((link, index) => ({ position: index + 1, link, title: null }));

describe('normalizeDomain', () => {
  it.each([
    ['Example.COM', 'example.com'],
    [' www.example.com ', 'example.com'],
    ['example.com.', 'example.com'],
    ['blog.example.com', 'blog.example.com'],
  ])('%j → %j', (input, expected) => {
    expect(normalizeDomain(input)).toBe(expected);
  });
});

describe('hostMatchesDomain', () => {
  it.each([
    ['example.com', 'example.com'],
    ['www.example.com', 'example.com'],
    ['example.com', 'www.example.com'],
    ['blog.example.com', 'example.com'],
    ['a.b.example.com', 'example.com'],
    ['EXAMPLE.com', 'example.COM'],
  ])('%s matches %s', (host, domain) => {
    expect(hostMatchesDomain(host, domain)).toBe(true);
  });

  it.each([
    ['notexample.com', 'example.com'],
    ['example.com.evil.net', 'example.com'],
    ['example.co', 'example.com'],
    ['example.com', 'blog.example.com'], // the parent isn't a subdomain of the child
    ['example.com', ''],
  ])('%s does not match %j', (host, domain) => {
    expect(hostMatchesDomain(host, domain)).toBe(false);
  });
});

describe('findPosition', () => {
  it('returns the first matching result', () => {
    const organic = results(
      'https://competitor.com/shoes',
      'https://blog.example.com/best-shoes',
      'https://www.example.com/shoes',
    );
    expect(findPosition(organic, 'example.com')).toEqual({
      position: 2,
      url: 'https://blog.example.com/best-shoes',
    });
  });

  it('returns null when the domain is not in the results', () => {
    expect(
      findPosition(results('https://a.com/', 'https://notexample.com/'), 'example.com'),
    ).toBeNull();
    expect(findPosition([], 'example.com')).toBeNull();
  });

  it('skips malformed links instead of failing', () => {
    expect(findPosition(results('not a url', 'https://example.com/x'), 'example.com')).toEqual({
      position: 2,
      url: 'https://example.com/x',
    });
  });

  it("uses the result's own position", () => {
    const organic: OrganicResult[] = [{ position: 7, link: 'https://example.com/', title: 'x' }];
    expect(findPosition(organic, 'www.example.com')?.position).toBe(7);
  });
});
