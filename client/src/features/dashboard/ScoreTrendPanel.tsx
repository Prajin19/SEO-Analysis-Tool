import type { ScanTrendPoint } from '@seo/shared';
import { CartesianGrid, Line, LineChart, Tooltip, XAxis, YAxis } from 'recharts';
import { formatDate, formatShortDay } from '../../lib/format';
import { ChartLegend, Panel, Plot } from './ChartPanel';
import { AXIS_TICK, GRID, SERIES, seriesStyle, timeDomain, TOOLTIP_TEXT } from './series';
import { scoreByDay, sitesOf, type ScoreDay } from './trendStats';

/** One sentence per site: its first and latest daily score. */
export function scoreTrendSummary(days: ScoreDay[], sites: string[]): string {
  const parts = sites.map((site) => {
    const scores = days.flatMap((d) => d.scores[site] ?? []);
    return scores.length === 1
      ? `${site} ${scores[0]}`
      : `${site} from ${scores[0]} to ${scores.at(-1)}`;
  });
  return `SEO score out of 100 by site: ${parts.join('; ')}.`;
}

/**
 * SEO score over time, one line per site. A site scanned several times in a day gets that day's
 * mean, so scanning five pages in a row doesn't draw a zigzag.
 */
export function ScoreTrendPanel({
  points,
  allSites,
}: {
  points: ScanTrendPoint[];
  /** Every site of the period, also those filtered out: a site's place decides its colour. */
  allSites: string[];
}) {
  const all = sitesOf(points);
  const sites = all.slice(0, SERIES.length);
  const days = scoreByDay(points, sites);
  return (
    <Panel title="SEO score by site" wide>
      <ChartLegend
        items={sites.map((site) => ({
          label: site,
          color: seriesStyle(allSites.indexOf(site)).color,
          line: { dash: seriesStyle(allSites.indexOf(site)).dash },
        }))}
      />
      <Plot summary={scoreTrendSummary(days, sites)}>
        <LineChart data={days} margin={{ top: 10, right: 20, bottom: 5, left: -15 }}>
          <CartesianGrid {...GRID} vertical={false} />
          <XAxis
            dataKey="time"
            type="number"
            scale="time"
            domain={timeDomain(days.map((d) => d.time))}
            ticks={days.length === 1 ? [days[0]!.time] : undefined}
            tick={AXIS_TICK}
            tickFormatter={formatShortDay}
          />
          <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tick={AXIS_TICK} />
          <Tooltip
            itemStyle={TOOLTIP_TEXT}
            labelFormatter={(t) => formatDate(new Date(Number(t)).toISOString())}
          />
          {sites.map((site) => (
            <Line
              key={site}
              name={site}
              // A function, not a path: Recharts would read the dots in "example.com" as nesting.
              dataKey={(day: ScoreDay) => day.scores[site]}
              stroke={seriesStyle(allSites.indexOf(site)).color}
              strokeWidth={2}
              strokeDasharray={seriesStyle(allSites.indexOf(site)).dash}
              dot={{ r: 4, fill: seriesStyle(allSites.indexOf(site)).color, strokeWidth: 0 }}
              connectNulls
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </Plot>
      <p className="muted chart-note">
        Average score of the pages scanned that day.
        {all.length > sites.length &&
          ` Showing the ${sites.length} most recently scanned of ${all.length} sites; choose a site above to see another.`}
      </p>
    </Panel>
  );
}
