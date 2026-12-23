/** Look-back periods, in days. 90 days at 4 checks a day fits one history response (400). */
export const PERIODS = [7, 30, 90] as const;
export type Period = (typeof PERIODS)[number];
export const DEFAULT_PERIOD: Period = 30;

/** The period in a URL parameter; anything unknown is the default. */
export function parsePeriod(value: string | null): Period {
  return PERIODS.find((period) => String(period) === value) ?? DEFAULT_PERIOD;
}

/** The local day `period` days ago, as an `<input type="date">` value (YYYY-MM-DD). */
export function periodStartDay(period: Period, now = new Date()): string {
  // Calendar arithmetic, not 24-hour steps, so a daylight-saving change can't shift the day.
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - period);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}
