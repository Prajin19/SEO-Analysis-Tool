/**
 * Line styles for charts with several series. The colours were checked for contrast and for the
 * common kinds of colour blindness; each also has its own dash, so colour is never the only cue.
 */
export const SERIES = [
  { color: 'var(--chart-1)', dash: undefined },
  { color: 'var(--chart-2)', dash: '8 4' },
  { color: 'var(--chart-3)', dash: '2 3' },
  { color: 'var(--chart-4)', dash: '10 3 2 3' },
] as const;

/** The style of the series at this place in its full list, so filtering never recolours a line. */
export function seriesStyle(index: number) {
  return SERIES[index % SERIES.length]!;
}

/** Tooltip values in the text colour: the series colours are for marks, not for reading. */
export const TOOLTIP_TEXT = { color: 'var(--text)' };

/** 12px keeps axis labels on one line, also on a phone. */
export const AXIS_TICK = { fontSize: 12 };
export const GRID = { stroke: 'var(--border)', strokeDasharray: '3 3' };

/** Without a time range the chart library can't place a single point, so give it a day each side. */
export function timeDomain(times: number[]): [number, number] {
  const [first, last] = [Math.min(...times), Math.max(...times)];
  const DAY = 86_400_000;
  return first === last ? [first - DAY, last + DAY] : [first, last];
}
