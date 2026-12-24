/**
 * Google ranking updates, to compare with ranking changes. Oldest first.
 *
 * Copied by hand from Google's Search Status Dashboard. Use the dates in each entry's text
 * ("Released … on", "complete as of"), not its listed start: a pre-announced update is listed from
 * the announcement (December 2026 core was announced on 24 November, released on 2 December).
 * Leave out updates that aren't released yet and ones that don't affect search rankings
 * (e.g. Discover). When adding one, also change UPDATES_CHECKED_ON.
 */
export interface AlgorithmUpdate {
  name: string;
  /** First and last day of the rollout (YYYY-MM-DD). */
  start: string;
  end: string;
}

export const UPDATES_SOURCE_URL =
  'https://status.search.google.com/products/rGHU1u87FJnkP6W2GwMi/history';
export const UPDATES_CHECKED_ON = '2026-12-23';

export const ALGORITHM_UPDATES: readonly AlgorithmUpdate[] = [
  { name: 'March 2026 spam update', start: '2026-03-24', end: '2026-03-25' },
  { name: 'March 2026 core update', start: '2026-03-27', end: '2026-04-08' },
  { name: 'May 2026 core update', start: '2026-05-21', end: '2026-06-02' },
  { name: 'June 2026 spam update', start: '2026-06-24', end: '2026-06-26' },
  { name: 'August 2026 spam update', start: '2026-08-18', end: '2026-08-21' },
  { name: 'September 2026 spam update', start: '2026-09-24', end: '2026-10-08' },
  { name: 'November 2026 core update', start: '2026-11-10', end: '2026-11-24' },
  { name: 'December 2026 core update', start: '2026-12-02', end: '2026-12-18' },
  { name: 'December 2026 spam update', start: '2026-12-08', end: '2026-12-09' },
];
