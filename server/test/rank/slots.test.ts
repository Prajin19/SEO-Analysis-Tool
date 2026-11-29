import { describe, expect, it } from 'vitest';
import {
  ALLOWED_INTERVAL_HOURS,
  DEFAULT_INTERVAL_HOURS,
  formatSlot,
  isAllowedInterval,
  isSlotOver,
  isSlotStart,
  nextSlotBoundary,
  parseSlot,
  rankRunIds,
  slotStart,
} from '../../src/rank/slots.js';

const utc = (iso: string) => new Date(iso);
const KEYWORD = '665f1c2e9b1d4a0012345678';

describe('allowed intervals', () => {
  it('allows only 6, 8, 12 and 24 hours (divide 24, at most 4 checks a day), default 6', () => {
    expect(ALLOWED_INTERVAL_HOURS).toEqual([6, 8, 12, 24]);
    expect(DEFAULT_INTERVAL_HOURS).toBe(6);
    for (const hours of ALLOWED_INTERVAL_HOURS) {
      expect(24 % hours).toBe(0);
      expect(24 / hours).toBeLessThanOrEqual(4);
    }
  });

  it.each([1, 2, 3, 4, 5, 7, 9, 10, 18, 48, 0, -6, 6.5, Number.NaN])(
    'rejects %s hours',
    (hours) => {
      expect(isAllowedInterval(hours)).toBe(false);
      expect(() => slotStart(new Date(), hours)).toThrow(RangeError);
    },
  );
});

describe('slotStart (6-hour default)', () => {
  it.each([
    ['2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'],
    ['2026-11-29T05:59:59.999Z', '2026-11-29T00:00:00.000Z'],
    ['2026-11-29T06:00:00.000Z', '2026-11-29T06:00:00.000Z'],
    ['2026-11-29T06:00:00.001Z', '2026-11-29T06:00:00.000Z'],
    ['2026-11-29T11:59:59.999Z', '2026-11-29T06:00:00.000Z'],
    ['2026-11-29T12:00:00.000Z', '2026-11-29T12:00:00.000Z'],
    ['2026-11-29T23:59:59.999Z', '2026-11-29T18:00:00.000Z'],
  ])('%s is in the slot starting %s', (now, expected) => {
    expect(slotStart(utc(now), 6).toISOString()).toBe(expected);
  });

  it('uses UTC: the same instant written with a time-zone offset gives the same slot', () => {
    // 11:30 in India (UTC+05:30) on the 29th is 06:00 UTC: the 06 slot, not the 06:00 local one.
    expect(slotStart(new Date('2026-11-29T11:30:00+05:30'), 6).toISOString()).toBe(
      '2026-11-29T06:00:00.000Z',
    );
  });

  it.each([
    // [label, 1 ms before the boundary, its slot start, the boundary, the next due time]
    [
      'across midnight',
      '2026-11-29T23:59:59.999Z',
      '2026-11-29T18:00:00.000Z',
      '2026-11-30T00:00:00.000Z',
      '2026-11-30T06:00:00.000Z',
    ],
    [
      'across a month end',
      '2026-11-30T23:59:59.999Z',
      '2026-11-30T18:00:00.000Z',
      '2026-12-01T00:00:00.000Z',
      '2026-12-01T06:00:00.000Z',
    ],
    [
      'across a year end',
      '2026-12-31T23:59:59.999Z',
      '2026-12-31T18:00:00.000Z',
      '2027-01-01T00:00:00.000Z',
      '2027-01-01T06:00:00.000Z',
    ],
    [
      'into a leap day',
      '2028-02-28T23:59:59.999Z',
      '2028-02-28T18:00:00.000Z',
      '2028-02-29T00:00:00.000Z',
      '2028-02-29T06:00:00.000Z',
    ],
    [
      'out of a leap day',
      '2028-02-29T23:59:59.999Z',
      '2028-02-29T18:00:00.000Z',
      '2028-03-01T00:00:00.000Z',
      '2028-03-01T06:00:00.000Z',
    ],
  ])('handles slots %s', (_label, justBefore, previousStart, boundary, nextDue) => {
    expect(slotStart(utc(justBefore), 6).toISOString()).toBe(previousStart);
    expect(nextSlotBoundary(utc(justBefore), 6).toISOString()).toBe(boundary);
    expect(slotStart(utc(boundary), 6).toISOString()).toBe(boundary); // a boundary starts its slot
    expect(nextSlotBoundary(utc(boundary), 6).toISOString()).toBe(nextDue);
  });

  it.each([
    [8, '2026-11-29T07:59:59.999Z', '2026-11-29T00:00:00.000Z'],
    [8, '2026-11-29T08:00:00.000Z', '2026-11-29T08:00:00.000Z'],
    [8, '2026-11-29T23:00:00.000Z', '2026-11-29T16:00:00.000Z'],
    [12, '2026-11-29T11:59:59.999Z', '2026-11-29T00:00:00.000Z'],
    [12, '2026-11-29T12:00:00.000Z', '2026-11-29T12:00:00.000Z'],
    [24, '2026-11-29T23:59:59.999Z', '2026-11-29T00:00:00.000Z'],
  ])('with a %i-hour interval, %s is in the slot starting %s', (hours, now, expected) => {
    expect(slotStart(utc(now), hours).toISOString()).toBe(expected);
  });

  it.each(ALLOWED_INTERVAL_HOURS)(
    'with %i-hour slots, every day has the same boundaries, starting at 00:00 UTC',
    (hours) => {
      const days = ['2026-03-29', '2026-10-25', '2026-11-29', '2028-02-29']; // incl. DST dates in Europe
      for (const day of days) {
        const starts = new Set<string>();
        for (let minute = 0; minute < 24 * 60; minute += 30) {
          const now = new Date(utc(`${day}T00:00:00.000Z`).getTime() + minute * 60_000);
          starts.add(slotStart(now, hours).toISOString().slice(11));
        }
        const expected = Array.from(
          { length: 24 / hours },
          (_, i) => `${String(i * hours).padStart(2, '0')}:00:00.000Z`,
        );
        expect([...starts]).toEqual(expected);
      }
    },
  );
});

describe('nextSlotBoundary', () => {
  it('is the next boundary, not now + interval: a check at 06:40 is next due at 12:00', () => {
    expect(nextSlotBoundary(utc('2026-11-29T06:40:00.000Z'), 6).toISOString()).toBe(
      '2026-11-29T12:00:00.000Z',
    );
  });

  it('from a slot start, is exactly one interval later', () => {
    expect(nextSlotBoundary(utc('2026-11-29T18:00:00.000Z'), 6).toISOString()).toBe(
      '2026-11-30T00:00:00.000Z',
    );
  });

  it('gives at most 4 checks a day at the default interval', () => {
    let due = slotStart(utc('2026-11-29T00:00:00.000Z'), 6);
    const checks: string[] = [];
    while (due.toISOString() < '2026-11-30') {
      checks.push(formatSlot(due));
      due = nextSlotBoundary(due, 6);
    }
    expect(checks).toEqual(['2026-11-29T00', '2026-11-29T06', '2026-11-29T12', '2026-11-29T18']);
  });
});

describe('isSlotOver / isSlotStart', () => {
  const start = utc('2026-11-29T06:00:00.000Z');

  it('a slot is over exactly at the next boundary, not a millisecond before', () => {
    expect(isSlotOver(start, 6, utc('2026-11-29T11:59:59.999Z'))).toBe(false);
    expect(isSlotOver(start, 6, utc('2026-11-29T12:00:00.000Z'))).toBe(true);
    expect(isSlotOver(start, 6, utc('2026-11-29T12:01:00.000Z'))).toBe(true); // a late retry
  });

  it('recognizes slot starts for the given interval', () => {
    expect(isSlotStart(start, 6)).toBe(true);
    expect(isSlotStart(start, 12)).toBe(false); // 06:00 isn't a 12-hour boundary
    expect(isSlotStart(utc('2026-11-29T06:00:00.001Z'), 6)).toBe(false);
  });
});

describe('formatSlot / parseSlot', () => {
  it('formats a slot start as yyyy-mm-ddTHH in UTC, and parses it back', () => {
    const start = utc('2026-11-29T06:00:00.000Z');
    expect(formatSlot(start)).toBe('2026-11-29T06');
    expect(parseSlot('2026-11-29T06')?.getTime()).toBe(start.getTime());
  });

  it('refuses to format a time that is not on a whole hour', () => {
    expect(() => formatSlot(utc('2026-11-29T06:30:00.000Z'))).toThrow(RangeError);
  });

  it.each([
    '2026-11-29T6',
    '2026-11-29 06',
    '2026-11-29T06:00',
    '2026-02-30T06', // no such day
    '2026-11-29T24', // no such hour
    '2026-13-01T00',
    '',
    'rank',
  ])('rejects the invalid label %j', (label) => {
    expect(parseSlot(label)).toBeNull();
  });
});

describe('rankRunIds', () => {
  it('builds both ids from one slot: rank:{keywordId}:{slot} and rank-{keywordId}-{slot}', () => {
    expect(rankRunIds(KEYWORD, utc('2026-11-29T06:00:00.000Z'), 6)).toEqual({
      runId: `rank:${KEYWORD}:2026-11-29T06`,
      jobId: `rank-${KEYWORD}-2026-11-29T06`,
    });
  });

  it('never puts a colon in the BullMQ jobId, for any allowed interval and slot', () => {
    for (const hours of ALLOWED_INTERVAL_HOURS) {
      for (let h = 0; h < 48; h++) {
        const start = slotStart(
          new Date(utc('2026-12-31T00:00:00.000Z').getTime() + h * 3_600_000),
          hours,
        );
        const { runId, jobId } = rankRunIds(KEYWORD, start, hours);
        expect(jobId).not.toContain(':');
        expect(jobId).toBe(runId.replaceAll(':', '-'));
      }
    }
  });

  it('gives the same ids for every moment inside a slot, and different ids across slots', () => {
    const ids = new Set<string>();
    for (const now of [
      '2026-11-29T06:00:00.000Z',
      '2026-11-29T08:15:00.000Z',
      '2026-11-29T11:59:59.999Z',
    ]) {
      ids.add(rankRunIds(KEYWORD, slotStart(utc(now), 6), 6).runId);
    }
    expect(ids.size).toBe(1);
    const next = rankRunIds(KEYWORD, slotStart(utc('2026-11-29T12:00:00.000Z'), 6), 6);
    expect(ids.has(next.runId)).toBe(false);
  });

  it('gives different ids for different keywords in the same slot', () => {
    const start = utc('2026-11-29T06:00:00.000Z');
    expect(rankRunIds(KEYWORD, start, 6).runId).not.toBe(
      rankRunIds('665f1c2e9b1d4a0012345679', start, 6).runId,
    );
  });

  it.each(['', 'not-an-id', '665F1C2E9B1D4A0012345678', '665f1c2e9b1d4a001234567', 'a:b'])(
    'rejects the keyword id %j',
    (keywordId) => {
      expect(() => rankRunIds(keywordId, utc('2026-11-29T06:00:00.000Z'), 6)).toThrow(RangeError);
    },
  );

  it('rejects a start time that is not a slot start for the interval', () => {
    expect(() => rankRunIds(KEYWORD, utc('2026-11-29T06:40:00.000Z'), 6)).toThrow(RangeError);
    expect(() => rankRunIds(KEYWORD, utc('2026-11-29T06:00:00.000Z'), 12)).toThrow(RangeError);
  });
});

describe('invalid dates', () => {
  const INVALID = new Date(Number.NaN);
  const VALID = utc('2026-11-29T06:00:00.000Z');

  it.each([
    ['slotStart', () => slotStart(INVALID, 6), 'now'],
    ['nextSlotBoundary', () => nextSlotBoundary(INVALID, 6), 'time'],
    ['isSlotOver (invalid start)', () => isSlotOver(INVALID, 6, VALID), 'start'],
    ['isSlotOver (invalid now)', () => isSlotOver(VALID, 6, INVALID), 'now'],
    ['isSlotStart', () => isSlotStart(INVALID, 6), 'time'],
    ['formatSlot', () => formatSlot(INVALID), 'start'],
  ] as const)('%s throws a RangeError naming the argument', (_name, call, argument) => {
    expect(call).toThrow(RangeError);
    expect(call).toThrow(`${argument} must be a valid Date`);
  });

  it('an unparseable date string is rejected the same way', () => {
    expect(() => slotStart(new Date('not a date'), 6)).toThrow('now must be a valid Date');
  });
});
