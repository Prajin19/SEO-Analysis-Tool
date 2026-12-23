import { ISO_COUNTRY_CODES } from '@seo/shared';

/**
 * Country options for the keyword form. The allowed codes come from the shared ISO 3166-1
 * allowlist (the same one the server validates with); the browser's Intl.DisplayNames only
 * supplies readable names in the user's language, falling back to the code itself.
 */
export function countryName(code: string): string {
  try {
    const names = new Intl.DisplayNames(undefined, { type: 'region', fallback: 'none' });
    return names.of(code.toUpperCase()) ?? code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}

export function countryOptions(): { code: string; name: string }[] {
  return [...ISO_COUNTRY_CODES]
    .map((code) => ({ code, name: countryName(code) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
