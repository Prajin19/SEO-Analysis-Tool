import type { Keyword, RankingSnapshot } from '@seo/shared';

/**
 * Ranking statistics for the summary tiles. Pure functions, so the rules are easy to test.
 *
 * A check where the domain wasn't in the top 10 has no position. It is never counted as 0 or as
 * an invented 11: averages leave it out (and the UI says how many checks they cover), and moving
 * into or out of the top 10 is its own kind of change, not a number of places.
 */

export type Position = number | null;

function ranked(positions: Position[]): number[] {
  return positions.filter((p) => p !== null);
}

/** The mean of the known positions, or null when there are none. */
export function averagePosition(positions: Position[]): number | null {
  const known = ranked(positions);
  return known.length === 0 ? null : known.reduce((sum, p) => sum + p, 0) / known.length;
}

export type RankChange =
  /** Positive places = moved up (towards position 1). */
  | { kind: 'moved'; places: number }
  | { kind: 'entered' }
  | { kind: 'dropped' }
  /** Outside the top 10 both times, so any movement is unknown. */
  | { kind: 'unranked' };

export function rankChange(from: Position, to: Position): RankChange {
  if (from === null) return { kind: to === null ? 'unranked' : 'entered' };
  if (to === null) return { kind: 'dropped' };
  return { kind: 'moved', places: from - to };
}

export interface ChangeText {
  text: string;
  tone: 'pass' | 'fail' | null;
}

/** A change in words, so its direction never depends on colour alone. */
export function describeChange(change: RankChange): ChangeText {
  switch (change.kind) {
    case 'entered':
      return { text: 'Entered top 10', tone: 'pass' };
    case 'dropped':
      return { text: 'Dropped out', tone: 'fail' };
    case 'unranked':
      return { text: 'Not in top 10', tone: null };
    case 'moved':
      if (change.places === 0) return { text: 'No change', tone: null };
      return change.places > 0
        ? { text: `Up ${change.places}`, tone: 'pass' }
        : { text: `Down ${-change.places}`, tone: 'fail' };
  }
}

/**
 * Sort key: biggest gain first. Entering the top 10 beats any move inside it and dropping out is
 * the biggest loss, since the real number of places is unknown but at least that important.
 */
function changeSortKey(change: RankChange): number {
  switch (change.kind) {
    case 'entered':
      return Infinity;
    case 'dropped':
      return -Infinity;
    case 'unranked':
      return 0;
    case 'moved':
      return change.places;
  }
}

export type SortDirection = 'descending' | 'ascending';

/** Compares two changes; an unknown change (null) goes last in both directions. */
export function compareChanges(
  a: RankChange | null,
  b: RankChange | null,
  direction: SortDirection,
): number {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  const [x, y] = [changeSortKey(a), changeSortKey(b)];
  if (x === y) return 0; // also avoids Infinity - Infinity, which is NaN
  return x > y === (direction === 'descending') ? -1 : 1;
}

export interface HistoryStats {
  checks: number;
  rankedChecks: number;
  latest: Position;
  best: Position;
  average: number | null;
  /** From the oldest to the newest check; null with fewer than two checks. */
  change: RankChange | null;
  /** When the oldest check ran. */
  since: string;
}

/** Statistics for one keyword's checks, newest first (as the API returns them). */
export function historyStats(snapshots: RankingSnapshot[]): HistoryStats | null {
  const newest = snapshots[0];
  const oldest = snapshots.at(-1);
  if (!newest || !oldest) return null;
  const positions = snapshots.map((s) => s.position);
  const known = ranked(positions);
  return {
    checks: snapshots.length,
    rankedChecks: known.length,
    latest: newest.position,
    best: known.length === 0 ? null : Math.min(...known),
    average: averagePosition(positions),
    change: snapshots.length < 2 ? null : rankChange(oldest.position, newest.position),
    since: oldest.checkedAt,
  };
}

export interface KeywordStats {
  /** Keywords with at least one finished check. */
  checked: number;
  inTop10: number;
  average: number | null;
}

/** Statistics across all tracked keywords, from each one's latest check. */
export function keywordStats(
  keywords: Pick<Keyword, 'lastCheckedAt' | 'lastPosition'>[],
): KeywordStats {
  const positions = keywords.filter((k) => k.lastCheckedAt !== null).map((k) => k.lastPosition);
  return {
    checked: positions.length,
    inTop10: ranked(positions).length,
    average: averagePosition(positions),
  };
}
