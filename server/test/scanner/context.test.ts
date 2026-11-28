import { describe, expect, it } from 'vitest';
import { createAnalyzerContext, resolveHttpUrl, siteHost } from '../../src/scanner/context.js';

const PAGE = 'https://www.example.com/blog/post';

describe('createAnalyzerContext', () => {
  it('uses the page URL as base when there is no <base> element', () => {
    const ctx = createAnalyzerContext('<html><head></head></html>', PAGE);
    expect(ctx.baseUrl.href).toBe(PAGE);
    expect(ctx.hasBaseElement).toBe(false);
  });

  it('uses an absolute <base href>', () => {
    const ctx = createAnalyzerContext(
      '<head><base href="https://cdn.example.org/assets/"></head>',
      PAGE,
    );
    expect(ctx.baseUrl.href).toBe('https://cdn.example.org/assets/');
    expect(ctx.hasBaseElement).toBe(true);
  });

  it('resolves a relative <base href> against the page URL', () => {
    const ctx = createAnalyzerContext('<head><base href="/docs/"></head>', PAGE);
    expect(ctx.baseUrl.href).toBe('https://www.example.com/docs/');
  });

  it('uses only the first <base> that has an href', () => {
    const ctx = createAnalyzerContext(
      '<head><base target="_blank"><base href="/first/"><base href="/second/"></head>',
      PAGE,
    );
    expect(ctx.baseUrl.href).toBe('https://www.example.com/first/');
  });

  it('ignores a javascript: base, as browsers do', () => {
    const ctx = createAnalyzerContext('<head><base href="javascript:alert(1)"></head>', PAGE);
    expect(ctx.baseUrl.href).toBe(PAGE);
    expect(ctx.hasBaseElement).toBe(false);
  });

  it('throws for a non-http(s) or relative finalUrl (a caller bug)', () => {
    expect(() => createAnalyzerContext('<p>x</p>', '/relative')).toThrow(/absolute http/);
    expect(() => createAnalyzerContext('<p>x</p>', 'ftp://example.com/')).toThrow(/absolute http/);
  });

  it('parses malformed HTML without throwing', () => {
    expect(() =>
      createAnalyzerContext('<html><head><title>Unclosed<body><div><p>oops', PAGE),
    ).not.toThrow();
  });
});

describe('resolveHttpUrl', () => {
  const base = new URL(PAGE);

  it('resolves relative paths', () => {
    expect(resolveHttpUrl('../about', base)?.href).toBe('https://www.example.com/about');
  });

  it('trims surrounding whitespace in the reference', () => {
    expect(resolveHttpUrl('  /contact  ', base)?.href).toBe('https://www.example.com/contact');
  });

  it('returns null for non-http(s) schemes', () => {
    expect(resolveHttpUrl('mailto:hi@example.com', base)).toBeNull();
    expect(resolveHttpUrl('javascript:void(0)', base)).toBeNull();
  });
});

describe('siteHost', () => {
  it('lowercases and strips a single leading www.', () => {
    expect(siteHost(new URL('https://WWW.Example.com/'))).toBe('example.com');
    expect(siteHost(new URL('https://blog.example.com/'))).toBe('blog.example.com');
  });
});
