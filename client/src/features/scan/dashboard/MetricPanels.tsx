import {
  FETCH_PERFORMANCE_THRESHOLDS,
  METRIC_LIMITS,
  type FetchPerfMetrics,
  type HeadingMetrics,
  type ImageMetrics,
  type LinkCheckResults,
  type LinkMetrics,
} from '@seo/shared';
import type { CSSProperties, ReactNode } from 'react';
import { formatBytes, formatMs } from '../../../lib/format';
import { percent, StackedBar, type Segment } from './StackedBar';

/** The dashboard's measurement panels. Each is built only from fields the scan already stores. */

export function Panel({
  id,
  title,
  wide = false,
  children,
}: {
  id: string;
  title: string;
  wide?: boolean;
  children: ReactNode;
}) {
  const headingId = `panel-${id}`;
  return (
    <section className={`card panel${wide ? ' panel--wide' : ''}`} aria-labelledby={headingId}>
      <h2 id={headingId}>{title}</h2>
      {children}
    </section>
  );
}

/* Links */

/** What the page's `<a href>` elements point to. Anything not counted lands in "Other". */
export function pageLinkSegments(links: LinkMetrics): Segment[] {
  const known = links.internal + links.external + links.samePage + links.nonHttp + links.invalid;
  const segments: Segment[] = [
    { label: 'Internal', value: links.internal, tone: 'primary' },
    { label: 'External', value: links.external, tone: 'info' },
    { label: 'Same page (#…)', value: links.samePage, tone: 'neutral' },
    { label: 'mailto:, tel: and other schemes', value: links.nonHttp, tone: 'neutral' },
    { label: 'Invalid', value: links.invalid, tone: 'fail' },
  ];
  const other = links.total - known;
  return other > 0 ? [...segments, { label: 'Other', value: other, tone: 'neutral' }] : segments;
}

export function linkCheckSegments(checks: LinkCheckResults): Segment[] {
  return [
    { label: 'Working', value: checks.ok, tone: 'pass' },
    { label: 'Redirected', value: checks.redirected.length, tone: 'info' },
    { label: 'Broken (404/410)', value: checks.broken.length, tone: 'fail' },
    { label: 'Couldn’t verify', value: checks.unverified.length, tone: 'neutral' },
  ];
}

export function LinksPanel({ links, checks }: { links: LinkMetrics; checks: LinkCheckResults }) {
  return (
    <Panel id="links" title="Links">
      <h3>On the page</h3>
      {links.total === 0 ? (
        <p className="muted">The page has no links.</p>
      ) : (
        <StackedBar segments={pageLinkSegments(links)} unit={['link', 'links']} />
      )}
      <p className="muted">{links.nofollow} marked nofollow.</p>

      <h3>Link check</h3>
      {checks.checked === 0 ? (
        <p className="muted">No links were checked.</p>
      ) : (
        <>
          <StackedBar segments={linkCheckSegments(checks)} unit={['link', 'links']} />
          <p className="muted">
            Checked {checks.checked} unique links (at most {METRIC_LIMITS.maxLinkCandidates} per
            scan, internal first). Only confirmed 404/410 responses count as broken.
          </p>
        </>
      )}
      {checks.broken.length > 0 && (
        <>
          <h3>Broken links</h3>
          <ul className="plain-list">
            {checks.broken.map((link) => (
              <li key={link.url}>
                <span className="url">{link.url}</span> (HTTP {link.status})
              </li>
            ))}
          </ul>
        </>
      )}
    </Panel>
  );
}

/* Images */

/** Share of images with an alt attribute, counting `alt=""` (decorative) as covered. */
export function altCoverage(images: ImageMetrics): number {
  return percent(images.withAlt + images.emptyAlt, images.total);
}

export function ImagesPanel({ images }: { images: ImageMetrics }) {
  return (
    <Panel id="images" title="Images and alt text">
      {images.total === 0 ? (
        <p className="muted">The page has no images.</p>
      ) : (
        <>
          <p className="metric">
            <span className="metric__value">{altCoverage(images)}%</span>{' '}
            <span className="metric__label">of images have an alt attribute</span>
          </p>
          <StackedBar
            unit={['image', 'images']}
            segments={[
              { label: 'With alt text', value: images.withAlt, tone: 'pass' },
              { label: 'Decorative (alt="")', value: images.emptyAlt, tone: 'neutral' },
              { label: 'No alt attribute', value: images.missingAlt, tone: 'warn' },
            ]}
          />
          {images.missingAltExamples.length > 0 && (
            <>
              <h3>Images with no alt attribute</h3>
              <ul className="plain-list">
                {images.missingAltExamples.map((src, i) => (
                  <li key={i} className="url">
                    {src}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </Panel>
  );
}

/* Headings */

export interface OutlineItem {
  level: number;
  /** The level this heading should have had at most (previous level + 1), when it skips. */
  skippedFrom: number | null;
}

/** The heading levels in order, marking each heading that jumps more than one level down. */
export function headingOutline(levels: number[]): OutlineItem[] {
  return levels.map((level, i) => {
    const previous = levels[i - 1]; // undefined for the first heading
    return { level, skippedFrom: previous !== undefined && level > previous + 1 ? previous : null };
  });
}

export function HeadingsPanel({ headings }: { headings: HeadingMetrics }) {
  const outline = headingOutline(headings.levels);
  return (
    <Panel id="headings" title="Heading outline">
      <dl className="facts facts--compact">
        <div className="fact">
          <dt>Headings</dt>
          <dd>{headings.total}</dd>
        </div>
        <div className="fact">
          <dt>H1</dt>
          <dd>{headings.h1Count}</dd>
        </div>
        <div className="fact">
          <dt>Skipped levels</dt>
          <dd>{headings.skips.length}</dd>
        </div>
        <div className="fact">
          <dt>Empty</dt>
          <dd>{headings.emptyCount}</dd>
        </div>
      </dl>
      {outline.length === 0 ? (
        <p className="muted">The page has no headings.</p>
      ) : (
        <>
          {/* Scrollable and focusable, so keyboard users can scroll a long outline too. */}
          <div className="outline" tabIndex={0} role="region" aria-label="Heading levels in order">
            <ol className="outline__list">
              {outline.map((item, i) => (
                <li
                  key={i}
                  className={`outline__item${item.skippedFrom !== null ? ' outline__item--skip' : ''}`}
                  style={{ '--level': item.level } as CSSProperties}
                >
                  H{item.level}
                  {item.skippedFrom !== null && (
                    <span className="outline__note">
                      {' '}
                      skips a level (after H{item.skippedFrom})
                    </span>
                  )}
                </li>
              ))}
            </ol>
          </div>
          {headings.total > headings.levels.length && (
            <p className="muted">
              Showing the first {headings.levels.length} of {headings.total} headings.
            </p>
          )}
        </>
      )}
    </Panel>
  );
}

/* Fetch timing */

export type TtfbRating = 'good' | 'needs-work' | 'slow';

export function ttfbRating(ms: number): TtfbRating {
  const t = FETCH_PERFORMANCE_THRESHOLDS;
  if (ms <= t.ttfbGoodMs) return 'good';
  if (ms <= t.ttfbPoorMs) return 'needs-work';
  return 'slow';
}

const RATING_TEXT: Record<TtfbRating, string> = {
  good: 'good',
  'needs-work': 'needs improvement',
  slow: 'slow',
};

export function FetchTimingPanel({ perf }: { perf: FetchPerfMetrics }) {
  const t = FETCH_PERFORMANCE_THRESHOLDS;
  // The scale runs a little past the slow threshold, or past the measurement if it's longer.
  const scaleMax = Math.max(t.ttfbPoorMs * 1.33, perf.ttfbMs * 1.1);
  const at = (ms: number) => `${Math.min(100, (ms / scaleMax) * 100)}%`;
  const rating = ttfbRating(perf.ttfbMs);
  const download = Math.max(0, perf.totalMs - perf.ttfbMs);
  return (
    <Panel id="timing" title="Basic page-fetch timing">
      <p className="muted">
        Measured from our server while downloading the page’s HTML. Not Core Web Vitals, and not
        what visitors experience in their browsers.
      </p>
      <p className="metric">
        <span className="metric__value">{formatMs(perf.ttfbMs)}</span>{' '}
        <span className="metric__label">
          time to first byte: {RATING_TEXT[rating]} (up to {formatMs(t.ttfbGoodMs)} is good, over{' '}
          {formatMs(t.ttfbPoorMs)} is slow)
        </span>
      </p>
      <div className="scale" aria-hidden="true">
        <span className="scale__zone tone--pass" style={{ width: at(t.ttfbGoodMs) }} />
        <span
          className="scale__zone tone--warn"
          style={{
            left: at(t.ttfbGoodMs),
            width: `calc(${at(t.ttfbPoorMs)} - ${at(t.ttfbGoodMs)})`,
          }}
        />
        <span
          className="scale__zone tone--fail"
          style={{ left: at(t.ttfbPoorMs), right: 0, width: 'auto' }}
        />
        <span className="scale__marker" style={{ left: at(perf.ttfbMs) }} />
      </div>

      <h3>Where the time went</h3>
      <StackedBar
        unit={['ms', 'ms']}
        segments={[
          { label: 'Waiting for the server (TTFB)', value: perf.ttfbMs, tone: 'primary' },
          { label: 'Downloading the HTML', value: download, tone: 'info' },
        ]}
      />
      <dl className="facts facts--compact">
        <div className="fact">
          <dt>HTTP status</dt>
          <dd>{perf.status}</dd>
        </div>
        <div className="fact">
          <dt>Total time</dt>
          <dd>{formatMs(perf.totalMs)}</dd>
        </div>
        <div className="fact">
          <dt>HTML size</dt>
          <dd>{formatBytes(perf.htmlBytes)}</dd>
        </div>
        <div className="fact">
          <dt>Redirects</dt>
          <dd>{perf.redirects}</dd>
        </div>
      </dl>
    </Panel>
  );
}
