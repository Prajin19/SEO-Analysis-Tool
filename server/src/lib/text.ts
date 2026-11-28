/**
 * Text helpers shared by all analyzers, so every text measurement follows the same rules.
 */

/**
 * Normalizes text the same way everywhere before it is measured or stored:
 * 1. Unicode NFC, so "é" typed as one character or as "e" + combining accent counts the same.
 * 2. Every run of whitespace (spaces, tabs, newlines, non-breaking spaces) becomes one space.
 * 3. Leading and trailing whitespace is trimmed.
 */
export function normalizeText(value: string): string {
  return value.normalize('NFC').replace(/\s+/gu, ' ').trim();
}

/**
 * Length in Unicode code points. JavaScript's `.length` counts UTF-16 code units, so an emoji
 * like "😀" would count as 2. Iterating a string yields code points, so it counts as 1.
 */
export function codePointLength(value: string): number {
  return Array.from(value).length;
}

/** Truncates to at most `max` code points, never splitting a surrogate pair. */
export function truncateCodePoints(value: string, max: number): string {
  const codePoints = Array.from(value);
  return codePoints.length <= max ? value : codePoints.slice(0, max).join('');
}
