import { describe, expect, it } from 'vitest';
import { analyzeCanonical } from '../../src/scanner/analyzers/canonical.js';
import { ctx, page } from './helpers.js';

const head = (tags: string) => ctx(page('', tags));

describe('analyzeCanonical', () => {
  it('measures an absolute, same-host canonical', () => {
    expect(
      analyzeCanonical(head('<link rel="canonical" href="https://www.example.com/blog/post">')),
    ).toEqual({
      count: 1,
      href: 'https://www.example.com/blog/post',
      resolved: 'https://www.example.com/blog/post',
      isAbsolute: true,
      sameHost: true,
    });
  });

  it('reports a missing canonical', () => {
    expect(analyzeCanonical(head(''))).toEqual({
      count: 0,
      href: null,
      resolved: null,
      isAbsolute: null,
      sameHost: null,
    });
  });

  it('resolves a relative canonical against the page URL and marks it not absolute', () => {
    expect(analyzeCanonical(head('<link rel="canonical" href="/blog/post">'))).toMatchObject({
      resolved: 'https://www.example.com/blog/post',
      isAbsolute: false,
      sameHost: true,
    });
  });

  it('resolves a relative canonical against <base href>', () => {
    const result = analyzeCanonical(
      head('<base href="https://cdn.example.org/"><link rel="canonical" href="post">'),
    );
    expect(result.resolved).toBe('https://cdn.example.org/post');
    expect(result.sameHost).toBe(false);
  });

  it('treats a protocol-relative URL as not absolute', () => {
    expect(
      analyzeCanonical(head('<link rel="canonical" href="//www.example.com/x">')),
    ).toMatchObject({ isAbsolute: false, resolved: 'https://www.example.com/x', sameHost: true });
  });

  it('reports a cross-host canonical, and does not ignore www for canonicals', () => {
    expect(
      analyzeCanonical(head('<link rel="canonical" href="https://example.com/blog/post">'))
        .sameHost,
    ).toBe(false);
  });

  it('counts duplicate canonicals and measures the first', () => {
    const result = analyzeCanonical(
      head('<link rel="canonical" href="/a"><link rel="canonical" href="/b">'),
    );
    expect(result.count).toBe(2);
    expect(result.href).toBe('/a');
  });

  it('matches rel as a case-insensitive token list', () => {
    expect(analyzeCanonical(head('<link rel="Canonical alternate" href="/a">')).count).toBe(1);
    expect(analyzeCanonical(head('<link rel="canonicalish" href="/a">')).count).toBe(0);
  });

  it('handles a canonical without href', () => {
    expect(analyzeCanonical(head('<link rel="canonical">'))).toEqual({
      count: 1,
      href: null,
      resolved: null,
      isAbsolute: null,
      sameHost: null,
    });
  });

  it('marks a non-http canonical as unresolvable', () => {
    expect(analyzeCanonical(head('<link rel="canonical" href="ftp://example.com/x">'))).toEqual({
      count: 1,
      href: 'ftp://example.com/x',
      resolved: null,
      isAbsolute: true,
      sameHost: null,
    });
  });
});
