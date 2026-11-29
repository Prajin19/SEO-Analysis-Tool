/**
 * UTC time slots for rank checks, and the ids derived from them.
 *
 * A day is divided into equal slots that start at 00:00 UTC. With the default 6-hour
 * interval the slots start at 00:00, 06:00, 12:00 and 18:00 UTC. Each keyword gets at most
 * one ranking snapshot per slot.
 *
 * - The interval must divide 24 (so every day has the same slots) and give at most four
 *   checks a day. Together that allows only 6, 8, 12 or 24 hours.
 * - Slots are computed from Unix time, never local time, so time zones and daylight-saving
 *   changes can't move them. Unix time starts at 00:00 UTC, and the interval divides 24
 *   hours, so `floor(time / interval) × interval` always lands on a slot boundary.
 * - The next check is due at the **next slot boundary** (`slotStart + interval`), never
 *   `now + interval`. That way a check that ran late (06:40) is due again at 12:00, not 12:40,
 *   and slots don't drift.
 * - One `slotStart` gives both ids for a run: the MongoDB `runId` (`rank:{keywordId}:{slot}`)
 *   and the BullMQ `jobId` (`rank-{keywordId}-{slot}`). BullMQ job ids must not contain `:`.
 *   They come from one function so they can never disagree.
 */

/** Allowed check intervals, in hours: divide 24 and give at most 4 checks a day. */
export const ALLOWED_INTERVAL_HOURS = [6, 8, 12, 24] as const;
export type IntervalHours = (typeof ALLOWED_INTERVAL_HOURS)[number];

export const DEFAULT_INTERVAL_HOURS: IntervalHours = 6;

const HOUR_MS = 60 * 60 * 1000;

export function isAllowedInterval(hours: number): hours is IntervalHours {
  return (ALLOWED_INTERVAL_HOURS as readonly number[]).includes(hours);
}

/** The interval in milliseconds. Throws for an interval that isn't allowed (a config bug). */
function intervalMs(hours: number): number {
  if (!isAllowedInterval(hours)) {
    throw new RangeError(
      `Rank check interval must be one of ${ALLOWED_INTERVAL_HOURS.join(', ')} hours, got ${hours}`,
    );
  }
  return hours * HOUR_MS;
}

/**
 * Throws for an invalid Date (e.g. `new Date(NaN)` or `new Date('garbage')`). Without this,
 * the maths below would quietly produce NaN or another invalid Date, and comparisons with NaN
 * are always false, so the bug would surface far away (or never). `name` says which argument.
 */
function assertValidDate(value: Date, name: string): void {
  if (Number.isNaN(value.getTime())) {
    throw new RangeError(`${name} must be a valid Date`);
  }
}

/** Start of the UTC slot that contains `now`. */
export function slotStart(now: Date, intervalHours: number): Date {
  assertValidDate(now, 'now');
  const ms = intervalMs(intervalHours);
  return new Date(Math.floor(now.getTime() / ms) * ms);
}

/**
 * Start of the slot after the one containing `time`: when the next check is due. For a
 * slot start this is simply `slotStart + interval`.
 */
export function nextSlotBoundary(time: Date, intervalHours: number): Date {
  assertValidDate(time, 'time');
  return new Date(slotStart(time, intervalHours).getTime() + intervalMs(intervalHours));
}

/** Whether the slot starting at `start` has ended by `now` (end is exclusive). */
export function isSlotOver(start: Date, intervalHours: number, now: Date): boolean {
  assertValidDate(start, 'start');
  assertValidDate(now, 'now');
  return now.getTime() >= start.getTime() + intervalMs(intervalHours);
}

/** Whether `time` is exactly a slot boundary for this interval. */
export function isSlotStart(time: Date, intervalHours: number): boolean {
  assertValidDate(time, 'time');
  return slotStart(time, intervalHours).getTime() === time.getTime();
}

/** A slot start as `yyyy-mm-ddTHH` in UTC, e.g. `2026-11-29T06`. */
export function formatSlot(start: Date): string {
  assertValidDate(start, 'start');
  if (start.getUTCMinutes() || start.getUTCSeconds() || start.getUTCMilliseconds()) {
    throw new RangeError('A slot start must be on a whole hour (UTC)');
  }
  return start.toISOString().slice(0, 13);
}

/** Parses `yyyy-mm-ddTHH` (UTC) back into a Date, or null if it isn't a valid slot label. */
export function parseSlot(label: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}$/.test(label)) return null;
  const date = new Date(`${label}:00:00.000Z`);
  // Rejects impossible dates such as 2026-02-30 or hour 24, which Date would roll over.
  return Number.isNaN(date.getTime()) || formatSlot(date) !== label ? null : date;
}

export interface RankRunIds {
  /** MongoDB snapshot id, unique per keyword and slot: `rank:{keywordId}:{slot}`. */
  runId: string;
  /** BullMQ job id for the same run, without colons: `rank-{keywordId}-{slot}`. */
  jobId: string;
}

/**
 * Both ids for one keyword in one slot. `keywordId` must be a 24-character hex ObjectId,
 * and `start` a slot start for `intervalHours`. Anything else is a programming error.
 */
export function rankRunIds(keywordId: string, start: Date, intervalHours: number): RankRunIds {
  if (!/^[0-9a-f]{24}$/.test(keywordId)) {
    throw new RangeError('keywordId must be a 24-character lowercase hex ObjectId');
  }
  if (!isSlotStart(start, intervalHours)) {
    throw new RangeError('start must be the start of a slot for this interval');
  }
  const slot = formatSlot(start);
  return { runId: `rank:${keywordId}:${slot}`, jobId: `rank-${keywordId}-${slot}` };
}
