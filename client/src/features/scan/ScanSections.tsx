import type { CheckFinding, ScanCheckSection, ScanChecks, ScanResult } from '@seo/shared';
import type { ReactNode } from 'react';
import { StatusBadge } from '../../components/StatusBadge';
import { formatBytes, formatMs } from '../../lib/format';
import { describeUnverified } from './scanErrors';
import { SECTION_LABELS } from './sectionLabels';

/**
 * The completed scan, one section per area. Every section shows its pass/warn/fail badge and
 * the findings behind it (from the shared `evaluateScan`), then the raw measurements.
 */

const FINDING_LABEL: Record<CheckFinding['level'], string> = {
  pass: 'OK',
  info: 'Note',
  warn: 'Warning',
  fail: 'Problem',
};

function Section({
  id,
  checks,
  note,
  children,
}: {
  id: ScanCheckSection;
  checks: ScanChecks;
  note?: ReactNode;
  children: ReactNode;
}) {
  const check = checks[id];
  const headingId = `section-${id}`;
  return (
    <section className="card scan-section" aria-labelledby={headingId}>
      <div className="scan-section__header">
        <h2 id={headingId}>{SECTION_LABELS[id]}</h2>
        <StatusBadge status={check.status} />
      </div>
      {note && <p className="muted">{note}</p>}
      <ul className="findings">
        {check.findings.map((finding, i) => (
          <li key={i} className={`finding finding--${finding.level}`}>
            <span className="visually-hidden">{FINDING_LABEL[finding.level]}: </span>
            {finding.message}
          </li>
        ))}
      </ul>
      <dl className="facts">{children}</dl>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const missing = <span className="muted">missing</span>;

export function ScanSections({ result, checks }: { result: ScanResult; checks: ScanChecks }) {
  const {
    title,
    metaDescription,
    headings,
    canonical,
    images,
    links,
    linkChecks,
    fetchPerf,
    document,
  } = result;
  return (
    <div className="scan-sections">
      <Section id="title" checks={checks}>
        <Fact label="Text">{title.text ?? missing}</Fact>
        <Fact label="Length">{title.length} characters</Fact>
        <Fact label="Title elements">{title.count}</Fact>
      </Section>

      <Section id="metaDescription" checks={checks}>
        <Fact label="Text">{metaDescription.text ?? missing}</Fact>
        <Fact label="Length">{metaDescription.length} characters</Fact>
        <Fact label="Meta descriptions">{metaDescription.count}</Fact>
      </Section>

      <Section id="headings" checks={checks}>
        <Fact label="H1 headings">
          {headings.h1Count}
          {headings.h1Texts.length > 0 && (
            <ul className="plain-list">
              {headings.h1Texts.map((text, i) => (
                <li key={i}>“{text}”</li>
              ))}
            </ul>
          )}
        </Fact>
        <Fact label="All headings">{headings.total}</Fact>
        <Fact label="Skipped levels">
          {headings.skips.length === 0
            ? 'none'
            : headings.skips.map((s) => `h${s.from} → h${s.to}`).join(', ')}
        </Fact>
        <Fact label="Empty headings">{headings.emptyCount}</Fact>
      </Section>

      <Section id="canonical" checks={checks}>
        <Fact label="Canonical links">{canonical.count}</Fact>
        <Fact label="Points to">
          {canonical.resolved ? <span className="url">{canonical.resolved}</span> : missing}
        </Fact>
        <Fact label="Same host">
          {canonical.sameHost === null ? '—' : canonical.sameHost ? 'yes' : 'no'}
        </Fact>
      </Section>

      <Section id="images" checks={checks}>
        <Fact label="Images">{images.total}</Fact>
        <Fact label="With alt text">{images.withAlt}</Fact>
        <Fact label='Decorative (alt="")'>{images.emptyAlt}</Fact>
        <Fact label="No alt attribute">
          {images.missingAlt}
          {images.missingAltExamples.length > 0 && (
            <ul className="plain-list">
              {images.missingAltExamples.map((src, i) => (
                <li key={i} className="url">
                  {src}
                </li>
              ))}
            </ul>
          )}
        </Fact>
      </Section>

      <Section
        id="links"
        checks={checks}
        note="Only confirmed 404/410 responses count as broken. Links that couldn't be verified (timeouts, bot protection, …) are listed separately."
      >
        <Fact label="Links on the page">
          {links.total} ({links.internal} internal, {links.external} external, {links.nofollow}{' '}
          nofollow)
        </Fact>
        <Fact label="Checked">
          {linkChecks.checked} ({linkChecks.ok} OK, {linkChecks.redirected.length} redirected)
        </Fact>
        <Fact label="Broken">
          {linkChecks.broken.length === 0 ? (
            'none'
          ) : (
            <ul className="plain-list">
              {linkChecks.broken.map((link) => (
                <li key={link.url}>
                  <span className="url">{link.url}</span> (HTTP {link.status})
                </li>
              ))}
            </ul>
          )}
        </Fact>
        <Fact label="Unverified">
          {linkChecks.unverified.length === 0 ? (
            'none'
          ) : (
            <ul className="plain-list">
              {linkChecks.unverified.map((link) => (
                <li key={link.url}>
                  <span className="url">{link.url}</span>:{' '}
                  {describeUnverified(link.reason, link.status)}
                </li>
              ))}
            </ul>
          )}
        </Fact>
      </Section>

      <Section
        id="performance"
        checks={checks}
        note="Measured from our server while downloading the page's HTML. These are not Core Web Vitals and don't reflect what visitors experience in their browsers."
      >
        <Fact label="HTTP status">{fetchPerf.status}</Fact>
        <Fact label="Time to first byte">{formatMs(fetchPerf.ttfbMs)}</Fact>
        <Fact label="Total download time">{formatMs(fetchPerf.totalMs)}</Fact>
        <Fact label="HTML size">{formatBytes(fetchPerf.htmlBytes)}</Fact>
        <Fact label="Redirects">{fetchPerf.redirects}</Fact>
      </Section>

      <Section id="indexing" checks={checks}>
        <Fact label="Robots directives">
          {document.robots.directives.length === 0 ? 'none' : document.robots.directives.join(', ')}
        </Fact>
        <Fact label="Language (lang)">{document.lang ?? missing}</Fact>
        <Fact label="Viewport">{document.viewport ?? missing}</Fact>
      </Section>
    </div>
  );
}
