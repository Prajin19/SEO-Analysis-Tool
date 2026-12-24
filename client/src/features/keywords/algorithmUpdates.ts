import { ALGORITHM_UPDATES, type AlgorithmUpdate, type RankingSnapshot } from '@seo/shared';

/** An update on the chart: its number, and its rollout cut to the time the chart covers. */
export interface UpdateMarker extends AlgorithmUpdate {
  number: number;
  from: number;
  to: number;
}

/** The updates that were rolling out at some point between the oldest and newest check. */
export function updateMarkers(
  snapshots: RankingSnapshot[],
  updates: readonly AlgorithmUpdate[] = ALGORITHM_UPDATES,
): UpdateMarker[] {
  if (snapshots.length === 0) return [];
  const times = snapshots.map((s) => Date.parse(s.checkedAt));
  const first = Math.min(...times);
  const last = Math.max(...times);
  return updates
    .map((update) => ({
      ...update,
      // Whole UTC days: the dashboard's text gives days, not times.
      from: Math.max(first, Date.parse(`${update.start}T00:00:00Z`)),
      to: Math.min(last, Date.parse(`${update.end}T23:59:59Z`)),
    }))
    .filter(({ from, to }) => from <= to)
    .map((update, i) => ({ ...update, number: i + 1 }));
}
