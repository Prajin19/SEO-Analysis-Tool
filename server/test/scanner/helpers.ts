import { createAnalyzerContext } from '../../src/scanner/context.js';
import type { AnalyzerContext } from '../../src/scanner/types.js';

export const PAGE_URL = 'https://www.example.com/blog/post';

/** Builds an analyzer context exactly as analyzePage() does: one parse, effective base URL. */
export function ctx(
  html: string,
  url: string = PAGE_URL,
  headers: Record<string, string> = {},
): AnalyzerContext {
  return createAnalyzerContext(html, url, headers);
}

/** Wraps body markup in a minimal document. */
export function page(body: string, head = ''): string {
  return `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
}
