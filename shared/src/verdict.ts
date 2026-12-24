import { ALGORITHM_UPDATES, UPDATES_CHECKED_ON, type AlgorithmUpdate } from './algorithmUpdates.js';
import type { ChangeEvent } from './changes.js';

/**
 * Did a keyword's Google position move after a page changed?
 *
 * The typical position before the change is compared with the typical position after it. The
 * answer says what happened **after** a change, never that the change caused it, and it is "can't
 * tell" whenever something else could explain the movement. Pure and deterministic: no AI, and
 * the clock is passed in.
 *
 * ```text
 *   14 days before | edit (between two scans) | 3 days to settle | 14 days after
 * ```
 */
export const VERDICT_RULES = {
  windowDays: 14,
  /** Google needs time to visit the page again, so the first days after a change don't count. */
  settlingDays: 3,
  /** Days with a check needed on each side. Days, not checks: there can be 4 checks a day. */
  minDays: 7,
  /** With more time than this between the two scans, it's unclear when the edit was made. */
  maxGapDays: 7,
  /** A smaller move is normal day-to-day movement. */
  minPlaces: 2,
} as const;

const DAY_MS = 86_400_000;
const iso = (time: number) => new Date(time).toISOString();

/**
 * Stands in for "not in the top 10" when positions are put in order. The real position is 11 or
 * worse, so a move computed with it is the smallest it can have been. It is never shown.
 */
const OUTSIDE_TOP_10 = 11;

export const CANT_TELL_REASONS = [
  /** The scans around the change are too far apart. */
  'change-date-unclear',
  /** The page changed again too soon before or after. */
  'other-change',
  /** Google was rolling out a ranking update. */
  'google-update',
  /** Our list of Google updates doesn't reach these days yet, so there may have been one. */
  'updates-not-checked',
  'too-few-checks',
  /** Outside the top 10 before and after, where positions aren't known. */
  'not-in-top-10',
] as const;
export type CantTellReason = (typeof CANT_TELL_REASONS)[number];

/** The days a verdict compared (ISO 8601): `from` is included, `to` is not. */
export interface ComparedDays {
  before: { from: string; to: string };
  after: { from: string; to: string };
}

export type Verdict =
  | {
      kind: 'improved' | 'worsened' | 'no-clear-change';
      /** Typical (median) position; null = not in the top 10. */
      before: number | null;
      after: number | null;
      /** False while days are still being added, so the answer can change. */
      final: boolean;
      compared: ComparedDays;
    }
  | { kind: 'measuring'; days: number; daysNeeded: number }
  | { kind: 'cant-tell'; reason: CantTellReason };

export interface RankCheck {
  checkedAt: string;
  position: number | null;
}

export interface VerdictInput {
  change: Pick<ChangeEvent, 'since' | 'seenAt'>;
  /** The page's other changes. */
  otherChanges: Pick<ChangeEvent, 'since' | 'seenAt'>[];
  /** The keyword's checks, in any order. */
  checks: RankCheck[];
  now: Date;
  updates?: readonly AlgorithmUpdate[];
  /** Last day (YYYY-MM-DD) the list of updates is known to be complete for. */
  updatesCheckedOn?: string;
}

/** The value a share `q` of the way through the sorted values (0.5 = the median). */
function quantile(values: number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * q;
  const low = sorted[Math.floor(at)]!;
  return low + (sorted[Math.ceil(at)]! - low) * (at % 1);
}

/** One position per UTC day with a check in [from, to): that day's median. */
function dailyPositions(checks: RankCheck[], from: number, to: number): number[] {
  const days = new Map<number, number[]>();
  for (const { checkedAt, position } of checks) {
    const time = Date.parse(checkedAt);
    if (time < from || time >= to) continue;
    const day = Math.floor(time / DAY_MS);
    days.set(day, [...(days.get(day) ?? []), position ?? OUTSIDE_TOP_10]);
  }
  return [...days.values()].map((positions) => quantile(positions, 0.5));
}

/**
 * How much the position normally moves about: the width of the middle 80% of the days, so a single
 * odd day hardly counts. The middle half was tried first. On simulated keywords that drift by
 * themselves it raised about twice as many false alarms (16% instead of 8%).
 */
function wobble(days: number[]): number {
  return quantile(days, 0.9) - quantile(days, 0.1);
}

/** Something other than the change that can move the position. */
interface Disturbance {
  reason: 'other-change' | 'google-update';
  from: number;
  /** When its effect is over. */
  to: number;
}

function disturbances(
  { otherChanges }: VerdictInput,
  updates: readonly AlgorithmUpdate[],
): Disturbance[] {
  return [
    ...otherChanges.map((other): Disturbance => ({
      reason: 'other-change',
      from: Date.parse(other.since),
      to: Date.parse(other.seenAt) + VERDICT_RULES.settlingDays * DAY_MS,
    })),
    ...updates.map((update): Disturbance => ({
      reason: 'google-update',
      from: Date.parse(update.start),
      to: Date.parse(update.end) + DAY_MS, // `end` is the last day of the rollout
    })),
  ];
}

/** A typical position as shown to users: null when it isn't in the top 10. */
const shown = (position: number) => (position > 10 ? null : position);

export function judgeChange(input: VerdictInput): Verdict {
  const { change, checks, updates = ALGORITHM_UPDATES } = input;
  const { windowDays, settlingDays, minDays, maxGapDays, minPlaces } = VERDICT_RULES;
  const now = input.now.getTime();
  const listedUntil = Date.parse(input.updatesCheckedOn ?? UPDATES_CHECKED_ON) + DAY_MS;
  const cantTell = (reason: CantTellReason): Verdict => ({ kind: 'cant-tell', reason });

  const since = Date.parse(change.since);
  const seenAt = Date.parse(change.seenAt);
  if (seenAt - since > maxGapDays * DAY_MS) return cantTell('change-date-unclear');

  // The two windows, shortened to the days nothing else could have affected.
  const settled = seenAt + settlingDays * DAY_MS;
  const beforeWindow = { from: since - windowDays * DAY_MS, cutBy: null as CantTellReason | null };
  const afterWindow = { to: settled + windowDays * DAY_MS, cutBy: null as CantTellReason | null };
  for (const { reason, from, to } of disturbances(input, updates)) {
    if (to <= since) {
      if (to > beforeWindow.from) Object.assign(beforeWindow, { from: to, cutBy: reason });
    } else if (from >= settled) {
      if (from < afterWindow.to) Object.assign(afterWindow, { to: from, cutBy: reason });
    } else {
      // Around the edit itself: its effect can't be told apart. (A change made just before this
      // one is also caught here, because it was still settling.)
      return cantTell(reason);
    }
  }

  const before = dailyPositions(checks, beforeWindow.from, since);
  if (before.length < minDays) {
    // The past won't get more checks, so this is final.
    const uncut = dailyPositions(checks, since - windowDays * DAY_MS, since);
    return cantTell(
      beforeWindow.cutBy && uncut.length >= minDays ? beforeWindow.cutBy : 'too-few-checks',
    );
  }

  const canReachMinDays = afterWindow.to - settled >= minDays * DAY_MS;
  if (afterWindow.cutBy && !canReachMinDays) return cantTell(afterWindow.cutBy);
  const collected = dailyPositions(checks, settled, afterWindow.to);
  if (collected.length < minDays) {
    return now < afterWindow.to
      ? { kind: 'measuring', days: collected.length, daysNeeded: minDays }
      : cantTell(afterWindow.cutBy ?? 'too-few-checks');
  }
  const afterEnd = Math.min(afterWindow.to, listedUntil, now);
  const after = dailyPositions(checks, settled, afterEnd);
  if (after.length < minDays) return cantTell('updates-not-checked');

  const [typicalBefore, typicalAfter] = [quantile(before, 0.5), quantile(after, 0.5)];
  if (shown(typicalBefore) === null && shown(typicalAfter) === null) {
    return cantTell('not-in-top-10');
  }
  const gained = typicalBefore - typicalAfter; // a lower position is better
  const isClear =
    Math.abs(gained) >= minPlaces && Math.abs(gained) > Math.max(wobble(before), wobble(after));
  return {
    kind: !isClear ? 'no-clear-change' : gained > 0 ? 'improved' : 'worsened',
    before: shown(typicalBefore),
    after: shown(typicalAfter),
    final: now >= afterWindow.to && listedUntil >= afterWindow.to,
    compared: {
      before: { from: iso(beforeWindow.from), to: iso(since) },
      after: { from: iso(settled), to: iso(afterEnd) },
    },
  };
}

/**
 * How another keyword moved over the days a verdict compared, as context for it. Null when that
 * keyword has too few days of checks on either side.
 */
export function comparePositions(
  checks: RankCheck[],
  { before, after }: ComparedDays,
): { before: number | null; after: number | null } | null {
  const sides = [before, after].map(({ from, to }) =>
    dailyPositions(checks, Date.parse(from), Date.parse(to)),
  );
  if (sides.some((days) => days.length < VERDICT_RULES.minDays)) return null;
  const [typicalBefore, typicalAfter] = sides.map((days) => shown(quantile(days, 0.5)));
  return { before: typicalBefore ?? null, after: typicalAfter ?? null };
}
