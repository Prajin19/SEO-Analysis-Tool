import type { Report, ReportFallbackReason, ReportPriority, ReportStatus } from '@seo/shared';
import { formatDateTime } from '../../lib/format';
import { SECTION_LABELS } from './sectionLabels';

/**
 * The scan's report (Milestone 6): written in the background after the scan, by Gemini when
 * possible and by the shared rules otherwise. The page polls while the status is pending or
 * generating (see ScanDetailPage), so this component only renders whatever state it is given.
 */

const PRIORITY_LABEL: Record<ReportPriority, string> = {
  high: 'High priority',
  medium: 'Medium priority',
  low: 'Low priority',
};

const FALLBACK_TEXT: Record<ReportFallbackReason, string> = {
  AI_DISABLED: 'AI reports are turned off on this server.',
  AI_DAILY_CAP: 'The daily limit for AI reports has been reached.',
  AI_ERROR: 'The AI service was unavailable.',
  AI_INVALID_OUTPUT: 'The AI’s answer didn’t pass validation, so it wasn’t used.',
};

function Source({ report }: { report: Report }) {
  if (report.source === 'ai') {
    return (
      <p className="muted report__source">
        Written by AI ({report.model}) from the measurements above ·{' '}
        {formatDateTime(report.generatedAt)}
      </p>
    );
  }
  return (
    <p className="muted report__source">
      Rules-based report{report.fallbackReason ? ` · ${FALLBACK_TEXT[report.fallbackReason]}` : ''}{' '}
      · {formatDateTime(report.generatedAt)}
    </p>
  );
}

export function ReportPanel({
  reportStatus,
  report,
}: {
  reportStatus: ReportStatus | null;
  report: Report | null;
}) {
  let body;
  if (report) {
    body = (
      <>
        <Source report={report} />
        <p className="report__summary">{report.summary}</p>
        {report.items.length > 0 && (
          <ol className="report__items">
            {report.items.map((item, i) => (
              <li key={i} className="report-item">
                <div className="report-item__header">
                  <span className={`priority priority--${item.priority}`}>
                    {PRIORITY_LABEL[item.priority]}
                  </span>
                  <span className="report-item__section">{SECTION_LABELS[item.section]}</span>
                </div>
                <p className="report-item__title">{item.title}</p>
                <p>{item.explanation}</p>
                <p>
                  <strong>Fix: </strong>
                  {item.fix}
                </p>
              </li>
            ))}
          </ol>
        )}
      </>
    );
  } else if (reportStatus === 'pending' || reportStatus === 'generating') {
    body = (
      <p role="status" className="muted">
        {reportStatus === 'pending' ? 'The report is queued…' : 'Writing the report…'} It appears
        here automatically.
      </p>
    );
  } else if (reportStatus === 'failed') {
    body = (
      <p className="muted">
        The report couldn’t be generated. The checks above are complete and still apply.
      </p>
    );
  } else {
    body = <p className="muted">No report for this scan (it was made before reports existed).</p>;
  }

  return (
    <section className="card report" aria-labelledby="report-heading">
      <h2 id="report-heading">Report</h2>
      {body}
    </section>
  );
}
