import type { JudgedChange, RankingSnapshot } from '@seo/shared';

/** A change on the ranking chart. Letters, because Google updates are numbered. */
export interface ChangeMarker {
  letter: string;
  /** When the change was first seen. */
  time: number;
  change: JudgedChange;
}

/** A to Z, then AA, AB, … */
function letterFor(index: number): string {
  const letter = String.fromCharCode(65 + (index % 26));
  return index < 26 ? letter : letterFor(Math.floor(index / 26) - 1) + letter;
}

/** The changes seen between the oldest and newest check, oldest first. */
export function changeMarkers(
  changes: JudgedChange[],
  snapshots: RankingSnapshot[],
): ChangeMarker[] {
  const times = snapshots.map((s) => Date.parse(s.checkedAt));
  const [first, last] = [Math.min(...times), Math.max(...times)];
  return changes
    .map((change) => ({ change, time: Date.parse(change.seenAt) }))
    .filter(({ time }) => time >= first && time <= last)
    .sort((a, b) => a.time - b.time)
    .map((marker, i) => ({ ...marker, letter: letterFor(i) }));
}
