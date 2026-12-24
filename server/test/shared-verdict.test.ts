import { comparePositions, judgeChange, type RankCheck, type VerdictInput } from '@seo/shared';
import { describe, expect, it } from 'vitest';

/**
 * Day 0 is the last scan before the edit and day 1 the first with it. So the 14 days before are
 * −14 to −1, days 1 to 3 are for settling, and the 14 days after are 4 to 17.
 */
const START = Date.UTC(2026, 0, 20, 1);
const at = (day: number, hour = 0) =>
  new Date(START + day * 86_400_000 + hour * 3_600_000).toISOString();
const dayName = (day: number) => at(day).slice(0, 10);

/** One check a day, an hour after the scan; `null` = not in the top 10. */
const checks = (firstDay: number, positions: (number | null)[]): RankCheck[] =>
  positions.map((position, i) => ({ checkedAt: at(firstDay + i, 1), position }));
const days = <T>(n: number, value: T): T[] => Array<T>(n).fill(value);

const BEFORE = checks(-14, days(14, 8));
const AFTER = checks(4, days(14, 5));

function judge(overrides: Partial<VerdictInput> = {}) {
  return judgeChange({
    change: { since: at(0), seenAt: at(1) },
    otherChanges: [],
    checks: [...BEFORE, ...AFTER],
    now: new Date(at(30)),
    updates: [],
    updatesCheckedOn: dayName(30),
    ...overrides,
  });
}
const cantTell = (reason: string) => ({ kind: 'cant-tell', reason });

describe('judgeChange: the comparison', () => {
  it('compares the typical position before and after', () => {
    expect(judge()).toMatchObject({ kind: 'improved', before: 8, after: 5, final: true });
    expect(judge({ checks: [...BEFORE, ...checks(4, days(14, 10))] })).toMatchObject({
      kind: 'worsened',
      after: 10,
    });
  });

  it('needs a move of at least 2 places', () => {
    expect(judge({ checks: [...BEFORE, ...checks(4, days(14, 7))] }).kind).toBe('no-clear-change');
    expect(judge({ checks: [...BEFORE, ...checks(4, days(14, 6))] }).kind).toBe('improved');
  });

  it('needs a move larger than the normal movement, on either side', () => {
    const jumpy = [3, 9, 4, 9, 3, 9, 8, 9, 3, 8, 9, 4, 9, 8]; // median 8, but often 3 or 4
    expect(judge({ checks: [...checks(-14, jumpy), ...AFTER] }).kind).toBe('no-clear-change');
    const jumpyAfter = [1, 9, 1, 9, 2, 9, 5, 5, 1, 9, 5, 2, 9, 5];
    expect(judge({ checks: [...BEFORE, ...checks(4, jumpyAfter)] }).kind).toBe('no-clear-change');
  });

  it('does not credit the change with a drift that was already under way', () => {
    const drifting = [9, 9, 8, 8, 8, 7, 7, 7, 7, 6, 6, 5, 5, 5]; // median 7
    const checked = [...checks(-14, drifting), ...checks(4, days(14, 4))];
    expect(judge({ checks: checked }).kind).toBe('no-clear-change');
  });

  it('is not moved by one odd day', () => {
    expect(judge({ checks: [...BEFORE, ...checks(4, [1, ...days(13, 8)])] })).toMatchObject({
      kind: 'no-clear-change',
      after: 8,
    });
  });

  it('ignores the settling days and checks outside the windows', () => {
    const noise = [...checks(-20, days(6, 1)), ...checks(1, days(3, 1)), ...checks(18, days(9, 1))];
    expect(judge({ checks: [...noise, ...AFTER, ...BEFORE] })).toMatchObject({
      before: 8,
      after: 5,
    });
  });

  it('handles entering and leaving the top 10 without inventing a position', () => {
    const outside = days(14, null);
    expect(judge({ checks: [...checks(-14, outside), ...AFTER] })).toMatchObject({
      kind: 'improved',
      before: null,
      after: 5,
    });
    expect(judge({ checks: [...BEFORE, ...checks(4, outside)] })).toMatchObject({
      kind: 'worsened',
      after: null,
    });
    // 11 → 10 may be a single place, so this isn't clear.
    expect(judge({ checks: [...checks(-14, outside), ...checks(4, days(14, 10))] }).kind).toBe(
      'no-clear-change',
    );
    expect(judge({ checks: [...checks(-14, outside), ...checks(4, outside)] })).toEqual(
      cantTell('not-in-top-10'),
    );
  });
});

describe('judgeChange: enough checks', () => {
  it('is still measuring until 7 days after settling, then answers provisionally', () => {
    const upTo = (n: number) => [...BEFORE, ...checks(4, days(n, 5))];
    expect(judge({ checks: BEFORE, now: new Date(at(2)) })).toEqual({
      kind: 'measuring',
      days: 0,
      daysNeeded: 7,
    });
    expect(judge({ checks: upTo(6), now: new Date(at(10)) })).toMatchObject({ days: 6 });
    expect(judge({ checks: upTo(7), now: new Date(at(11)) })).toMatchObject({
      kind: 'improved',
      final: false,
    });
  });

  it('counts days, not checks', () => {
    const fourADay = [4, 5, 6].flatMap((day) =>
      [1, 7, 13, 19].map((hour) => ({ checkedAt: at(day, hour), position: 5 })),
    );
    expect(judge({ checks: [...BEFORE, ...fourADay], now: new Date(at(7)) }).kind).toBe(
      'measuring',
    );
  });

  it('can’t tell when checks are missing for good', () => {
    expect(judge({ checks: [...BEFORE.slice(0, 6), ...AFTER] })).toEqual(
      cantTell('too-few-checks'),
    );
    expect(judge({ checks: [...BEFORE, ...AFTER.slice(0, 6)] })).toEqual(
      cantTell('too-few-checks'),
    );
  });

  it('can’t tell when the scans are too far apart to date the edit', () => {
    expect(judge({ change: { since: at(-7), seenAt: at(1) } })).toEqual(
      cantTell('change-date-unclear'),
    );
  });
});

describe('judgeChange: other explanations', () => {
  const update = (start: number, end: number) => ({
    updates: [{ name: 'Test update', start: dayName(start), end: dayName(end) }],
  });
  const other = (since: number) => ({
    otherChanges: [{ since: at(since), seenAt: at(since + 1) }],
  });

  it('can’t tell when a Google update or another change is around the edit', () => {
    expect(judge(update(1, 2))).toEqual(cantTell('google-update'));
    expect(judge(update(-30, 0))).toEqual(cantTell('google-update'));
    expect(judge(other(2))).toEqual(cantTell('other-change'));
    expect(judge(other(-2))).toEqual(cantTell('other-change')); // was still settling
  });

  it('uses only the unaffected days when enough of them remain', () => {
    const disturbed = [...checks(-14, [...days(5, 1), ...days(9, 8)]), ...AFTER];
    expect(judge({ checks: disturbed, ...update(-14, -10) })).toMatchObject({
      kind: 'improved',
      before: 8,
    });
    const later = [...BEFORE, ...checks(4, [...days(8, 5), ...days(6, 10)])];
    expect(judge({ checks: later, ...other(12) })).toMatchObject({ kind: 'improved', after: 5 });
  });

  it('can’t tell when too few unaffected days remain', () => {
    expect(judge(update(-14, -5))).toEqual(cantTell('google-update'));
    expect(judge(other(-9))).toEqual(cantTell('other-change'));
    // Known at once: waiting for more checks can't help.
    expect(judge({ ...other(8), checks: BEFORE, now: new Date(at(9)) })).toEqual(
      cantTell('other-change'),
    );
  });

  it('ignores updates and changes outside the windows', () => {
    expect(judge(update(-40, -16)).kind).toBe('improved');
    expect(judge(update(20, 25)).kind).toBe('improved');
    expect(judge(other(-30)).kind).toBe('improved');
  });

  it('can’t tell for days our list of Google updates doesn’t reach', () => {
    expect(judge({ updatesCheckedOn: dayName(8) })).toEqual(cantTell('updates-not-checked'));
    expect(judge({ updatesCheckedOn: dayName(12) })).toMatchObject({
      kind: 'improved',
      final: false,
    });
  });
});

describe('the days a verdict compared', () => {
  it('are the full windows when nothing got in the way', () => {
    expect(judge()).toMatchObject({
      compared: { before: { from: at(-14), to: at(0) }, after: { from: at(4), to: at(18) } },
    });
  });

  it('leave out the days another change could have affected', () => {
    const later = { since: at(12), seenAt: at(13) };
    expect(judge({ otherChanges: [later] })).toMatchObject({ compared: { after: { to: at(12) } } });
  });

  it('end now while days are still being added', () => {
    expect(judge({ now: new Date(at(12)) })).toMatchObject({ compared: { after: { to: at(12) } } });
  });
});

describe('comparePositions', () => {
  const compared = {
    before: { from: at(-14), to: at(0) },
    after: { from: at(4), to: at(18) },
  };

  it('gives another keyword’s typical positions over the same days', () => {
    expect(comparePositions([...BEFORE, ...AFTER], compared)).toEqual({ before: 8, after: 5 });
    expect(comparePositions([...BEFORE, ...checks(4, days(14, null))], compared)).toEqual({
      before: 8,
      after: null,
    });
  });

  it('is null with fewer than 7 days of checks on either side', () => {
    expect(comparePositions([...BEFORE, ...AFTER.slice(0, 6)], compared)).toBeNull();
    expect(comparePositions([...BEFORE.slice(0, 6), ...AFTER], compared)).toBeNull();
  });
});
