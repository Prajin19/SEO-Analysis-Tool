import {
  AiReportOutputSchema,
  buildRulesReport,
  evaluateScan,
  groundingProblem,
  priorityLabel,
  REPORT_LIMITS,
  ReportSchema,
  ScanSchema,
  SECTION_RATIONALE,
  sortByPriority,
  type AiReportOutput,
  type Report,
  type ReportItem,
} from '@seo/shared';
import { describe, expect, it } from 'vitest';
import { perfectResult, resultWithIssues } from './helpers/scanResult.js';

const item = (overrides: Partial<ReportItem> = {}): ReportItem => ({
  section: 'links',
  priority: 'high',
  title: 'A link is broken',
  explanation: 'Dead ends.',
  fix: 'Fix the link.',
  ...overrides,
});

describe('priorityLabel (fixList priority → label)', () => {
  it.each([
    [40, 'high'], // indexing fail
    [30, 'high'], // title or links fail
    [20, 'medium'], // other fail, or an indexing warning
    [15, 'medium'], // title or links warning
    [10, 'low'], // warning in a 10-point section
  ])('%i → %s', (priority, label) => {
    expect(priorityLabel(priority)).toBe(label);
  });
});

describe('buildRulesReport', () => {
  it('lists every issue, most important first, with a rationale and the fix', () => {
    const report = buildRulesReport(evaluateScan(resultWithIssues()));
    expect(report.items.map((i) => [i.section, i.priority])).toEqual([
      ['links', 'high'],
      ['images', 'low'],
    ]);
    expect(report.items[0]?.explanation).toBe(SECTION_RATIONALE.links);
    expect(report.items[0]?.fix).toMatch(/broken links/);
    expect(report.summary).toBe(
      'SEO score 80/100 (needs work). Found 1 problem and 1 warning. Start with: 1 link is broken (404 or 410).',
    );
  });

  it('has no items, and says so, when every check passes', () => {
    const report = buildRulesReport(evaluateScan(perfectResult()));
    expect(report.items).toEqual([]);
    expect(report.summary).toMatch(/^SEO score 100\/100 \(good\)\. No problems/);
  });

  it('is deterministic', () => {
    const checks = evaluateScan(resultWithIssues());
    expect(buildRulesReport(checks)).toEqual(buildRulesReport(checks));
  });
});

describe('groundingProblem (AI output must match the checks)', () => {
  const checks = evaluateScan(resultWithIssues()); // links: fail, images: warn
  const output = (items: ReportItem[]): AiReportOutput => ({ summary: 'S', items });

  it('accepts items only for sections with issues, covering every failure', () => {
    expect(groundingProblem(output([item(), item({ section: 'images' })]), checks)).toBeNull();
    expect(groundingProblem(output([item()]), checks)).toBeNull(); // a warning may be left out
  });

  it('rejects an item about a passing section (an invented issue)', () => {
    expect(groundingProblem(output([item(), item({ section: 'title' })]), checks)).toMatch(
      /"title", which has no issues/,
    );
  });

  it('rejects output that leaves out a failing section', () => {
    expect(groundingProblem(output([item({ section: 'images' })]), checks)).toMatch(
      /no item for failing section "links"/,
    );
  });

  it('requires no items for a page with no issues', () => {
    const clean = evaluateScan(perfectResult());
    expect(groundingProblem(output([]), clean)).toBeNull();
    expect(groundingProblem(output([item()]), clean)).not.toBeNull();
  });
});

describe('AiReportOutputSchema', () => {
  it('rejects unknown sections or priorities, empty text and too many items', () => {
    const ok = { summary: 'S', items: [item()] };
    expect(AiReportOutputSchema.safeParse(ok).success).toBe(true);
    for (const bad of [
      { ...ok, items: [{ ...item(), section: 'speed' }] },
      { ...ok, items: [{ ...item(), priority: 'urgent' }] },
      { ...ok, items: [{ ...item(), fix: '   ' }] },
      { ...ok, summary: '' },
      { ...ok, items: Array.from({ length: REPORT_LIMITS.maxAiItems + 1 }, () => item()) },
      { summary: 'S' },
    ]) {
      expect(AiReportOutputSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('sortByPriority', () => {
  it('orders high → low and keeps the order of equal priorities', () => {
    const items = [
      item({ priority: 'low', title: 'a' }),
      item({ priority: 'high', title: 'b' }),
      item({ priority: 'low', title: 'c' }),
      item({ priority: 'medium', title: 'd' }),
    ];
    expect(sortByPriority(items).map((i) => i.title)).toEqual(['b', 'd', 'a', 'c']);
  });
});

describe('ReportSchema and the scan it belongs to', () => {
  const report: Report = {
    source: 'ai',
    model: 'gemini-test',
    fallbackReason: null,
    summary: 'S',
    items: [item()],
    generatedAt: '2026-12-11T10:00:00.000Z',
  };
  const scan = {
    id: '665f1c2e9b1d4a0012345678',
    url: 'https://example.com/',
    hostname: 'example.com',
    scanStatus: 'completed' as const,
    scanError: null,
    createdAt: '2026-12-11T10:00:00.000Z',
    startedAt: '2026-12-11T10:00:00.000Z',
    completedAt: '2026-12-11T10:00:02.000Z',
    result: perfectResult(),
  };

  it('requires an AI report to name its model and have no fallback reason', () => {
    expect(ReportSchema.safeParse(report).success).toBe(true);
    expect(ReportSchema.safeParse({ ...report, model: null }).success).toBe(false);
    expect(ReportSchema.safeParse({ ...report, fallbackReason: 'AI_ERROR' }).success).toBe(false);
  });

  it('has a report exactly when reportStatus is completed', () => {
    const ok = (reportStatus: string | null, r: Report | null) =>
      ScanSchema.safeParse({ ...scan, reportStatus, report: r }).success;
    expect(ok('completed', report)).toBe(true);
    expect(ok('pending', null)).toBe(true);
    expect(ok(null, null)).toBe(true);
    expect(ok('completed', null)).toBe(false);
    expect(ok('pending', report)).toBe(false);
  });

  it('allows a report status only on a completed scan', () => {
    const failed = {
      ...scan,
      scanStatus: 'failed',
      result: null,
      scanError: { code: 'TIMEOUT', message: 'Timed out' },
      reportStatus: 'pending',
      report: null,
    };
    expect(ScanSchema.safeParse(failed).success).toBe(false);
  });
});
