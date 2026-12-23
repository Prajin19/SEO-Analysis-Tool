/** CSV files (RFC 4180) that are safe to open in a spreadsheet. */

export type CsvValue = string | number | null;

/**
 * Text a spreadsheet would run as a formula (CSV injection). Keywords and ranking URLs come from
 * users and other sites, so `=HYPERLINK(…)` must arrive as text, not as a live formula.
 */
const FORMULA_START = /^\s*[=+\-@]|^[\t\r\n]/;

function csvCell(value: CsvValue): string {
  if (value === null) return '';
  if (typeof value === 'number') return String(value); // a real number, so -5 stays -5
  // A leading apostrophe is the usual "treat this as text" marker.
  const text = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(header: string[], rows: CsvValue[][]): string {
  return [header, ...rows].map((row) => row.map(csvCell).join(',') + '\r\n').join('');
}

/** Saves text the page already has as a file, without a server request. */
export function downloadCsv(filename: string, csv: string): void {
  // The byte-order mark makes Excel read the file as UTF-8, so "café" isn't garbled.
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  // Freed on the next tick, once the browser has started the download.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
