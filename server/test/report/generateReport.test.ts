import { ObjectId } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureScanIndexes, SCANS_COLLECTION } from '../../src/db/mongo.js';
import {
  createScanRepository,
  type Owner,
  type ScanRepository,
} from '../../src/models/scanRepository.js';
import { GeminiError, type GeminiClient } from '../../src/report/geminiClient.js';
import {
  buildReport,
  processReportJob,
  type BuildReportDeps,
} from '../../src/report/generateReport.js';
import {
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryMongo,
  type MemoryMongo,
} from '../helpers/memoryMongo.js';
import { perfectResult, resultWithIssues } from '../helpers/scanResult.js';

const NOW = new Date('2026-12-11T10:00:00.000Z');

/** A grounded answer for `resultWithIssues()` (links fail, images warn), deliberately unsorted. */
const GOOD_ANSWER = {
  summary: 'Fix the broken link first.',
  items: [
    {
      section: 'images',
      priority: 'low',
      title: 'Alt text missing',
      explanation: 'Accessibility.',
      fix: 'Add alt.',
    },
    {
      section: 'links',
      priority: 'high',
      title: 'Broken link',
      explanation: 'Dead end.',
      fix: 'Update it.',
    },
  ],
};

function fakeGemini(generateJson: GeminiClient['generateJson']): GeminiClient {
  return { model: 'gemini-test', generateJson: vi.fn(generateJson) };
}

function deps(overrides: Partial<BuildReportDeps> = {}): BuildReportDeps {
  return {
    gemini: fakeGemini(async () => GOOD_ANSWER),
    reserveAiCall: vi.fn(async () => true),
    logError: vi.fn(),
    now: () => NOW,
    ...overrides,
  };
}

const NOT_FINAL = { isFinalAttempt: false };
const FINAL = { isFinalAttempt: true };

describe('buildReport: AI report', () => {
  it('uses a valid, grounded answer, sorted high → low, with the model name', async () => {
    const d = deps();
    const report = await buildReport(resultWithIssues(), NOT_FINAL, d);
    expect(report).toMatchObject({
      source: 'ai',
      model: 'gemini-test',
      fallbackReason: null,
      summary: 'Fix the broken link first.',
      generatedAt: NOW,
    });
    expect(report.items.map((i) => i.section)).toEqual(['links', 'images']);
    expect(d.reserveAiCall).toHaveBeenCalledTimes(1);
  });
});

describe('buildReport: rules fallback', () => {
  it('a page with no issues gets the rules report and no AI call', async () => {
    const d = deps();
    const report = await buildReport(perfectResult(), NOT_FINAL, d);
    expect(report).toMatchObject({ source: 'rules', fallbackReason: null, items: [] });
    expect(d.reserveAiCall).not.toHaveBeenCalled();
    expect(d.gemini?.generateJson).not.toHaveBeenCalled();
  });

  it('no Gemini client → AI_DISABLED', async () => {
    const report = await buildReport(resultWithIssues(), NOT_FINAL, deps({ gemini: null }));
    expect(report).toMatchObject({ source: 'rules', model: null, fallbackReason: 'AI_DISABLED' });
    expect(report.items.length).toBeGreaterThan(0);
  });

  it('daily cap reached → AI_DAILY_CAP, and Gemini is not called', async () => {
    const d = deps({ reserveAiCall: async () => false });
    const report = await buildReport(resultWithIssues(), NOT_FINAL, d);
    expect(report.fallbackReason).toBe('AI_DAILY_CAP');
    expect(d.gemini?.generateJson).not.toHaveBeenCalled();
  });

  it('an answer that breaks the schema → AI_INVALID_OUTPUT (not retried)', async () => {
    const d = deps({ gemini: fakeGemini(async () => ({ summary: 'S', items: 'nope' })) });
    const report = await buildReport(resultWithIssues(), NOT_FINAL, d);
    expect(report.fallbackReason).toBe('AI_INVALID_OUTPUT');
    expect(d.logError).toHaveBeenCalledWith(
      expect.stringMatching(/does not match the schema/),
      expect.anything(),
    );
  });

  it('an answer that invents an issue → AI_INVALID_OUTPUT', async () => {
    const invented = {
      ...GOOD_ANSWER,
      items: [...GOOD_ANSWER.items, { ...GOOD_ANSWER.items[1]!, section: 'title' }],
    };
    const report = await buildReport(
      resultWithIssues(),
      NOT_FINAL,
      deps({ gemini: fakeGemini(async () => invented) }),
    );
    expect(report.fallbackReason).toBe('AI_INVALID_OUTPUT');
    expect(report.source).toBe('rules');
  });

  it('a non-retryable Gemini error → AI_ERROR at once', async () => {
    const gemini = fakeGemini(async () => {
      throw new GeminiError('GEMINI_AUTH', 'Gemini rejected the API key');
    });
    const report = await buildReport(resultWithIssues(), NOT_FINAL, deps({ gemini }));
    expect(report.fallbackReason).toBe('AI_ERROR');
  });

  it('an unexpected error (a bug) still ends in a report', async () => {
    const gemini = fakeGemini(async () => {
      throw new Error('boom');
    });
    const report = await buildReport(resultWithIssues(), NOT_FINAL, deps({ gemini }));
    expect(report.fallbackReason).toBe('AI_ERROR');
  });
});

describe('buildReport: retries', () => {
  const rateLimited = () =>
    fakeGemini(async () => {
      throw new GeminiError('GEMINI_RATE_LIMITED', 'Gemini rate limit or quota reached');
    });

  it('throws a retryable error while attempts remain, so BullMQ retries', async () => {
    await expect(
      buildReport(resultWithIssues(), NOT_FINAL, deps({ gemini: rateLimited() })),
    ).rejects.toMatchObject({ code: 'GEMINI_RATE_LIMITED' });
  });

  it('falls back on the final attempt instead of throwing', async () => {
    const report = await buildReport(resultWithIssues(), FINAL, deps({ gemini: rateLimited() }));
    expect(report.fallbackReason).toBe('AI_ERROR');
  });
});

describe('processReportJob and the report lifecycle (in-memory MongoDB)', () => {
  let mongo: MemoryMongo;
  let scans: ScanRepository;
  const owner: Owner = { userId: new ObjectId() };

  beforeAll(async () => {
    mongo = await startMemoryMongo();
    await ensureScanIndexes(mongo.db);
    scans = createScanRepository(mongo.db, { now: () => NOW });
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

  afterAll(async () => {
    await mongo?.stop();
  });

  beforeEach(async () => {
    await mongo.db.collection(SCANS_COLLECTION).deleteMany({});
  });

  async function completedScan(result = resultWithIssues()) {
    const doc = await scans.insertRunning(owner, { url: result.url, hostname: 'example.com' });
    await scans.markCompleted(owner, doc._id, result);
    return doc._id;
  }

  const run = (id: ObjectId, d = deps(), attempt = NOT_FINAL) =>
    processReportJob(id, attempt, { ...d, scans });

  it('pending → generating → completed, storing the report', async () => {
    const id = await completedScan();
    expect(await scans.requestReport(owner, id)).toBe(true);
    expect(await scans.findOpenReports(10)).toEqual([id]);

    const outcome = await run(id);
    expect(outcome).toEqual({ status: 'completed', source: 'ai', fallbackReason: null });
    const doc = await scans.findForReport(id);
    expect(doc?.reportStatus).toBe('completed');
    expect(doc?.report).toMatchObject({ source: 'ai', generatedAt: NOW });
    expect(await scans.findOpenReports(10)).toEqual([]);
  });

  it('runs once: a second run of the same job skips and keeps the stored report', async () => {
    const id = await completedScan();
    await scans.requestReport(owner, id);
    await run(id);
    const gemini = fakeGemini(async () => GOOD_ANSWER);
    expect(await run(id, deps({ gemini }))).toEqual({
      status: 'skipped',
      reason: 'report is completed',
    });
    expect(gemini.generateJson).not.toHaveBeenCalled();
  });

  it('resumes a report left "generating" by a crash', async () => {
    const id = await completedScan();
    await scans.requestReport(owner, id);
    await scans.markReportGenerating(id);
    expect(await scans.findOpenReports(10)).toEqual([id]);
    expect((await run(id)).status).toBe('completed');
  });

  it('skips scans whose report was never requested, and unknown scans', async () => {
    const id = await completedScan();
    expect(await run(id)).toEqual({ status: 'skipped', reason: 'report is not requested' });
    expect(await run(new ObjectId())).toEqual({ status: 'skipped', reason: 'scan not found' });
  });

  it('requestReport only works for the owner’s completed scan, once', async () => {
    const id = await completedScan();
    expect(await scans.requestReport({ userId: new ObjectId() }, id)).toBe(false);
    expect(await scans.requestReport(owner, id)).toBe(true);
    expect(await scans.requestReport(owner, id)).toBe(false);

    const running = await scans.insertRunning(owner, {
      url: 'https://x.test/',
      hostname: 'x.test',
    });
    expect(await scans.requestReport(owner, running._id)).toBe(false);
  });

  it('markReportFailed closes an open report; a failed report is not run again', async () => {
    const id = await completedScan();
    await scans.requestReport(owner, id);
    expect(await scans.markReportFailed(id)).toBe(true);
    expect(await scans.markReportFailed(id)).toBe(false);
    expect(await run(id)).toEqual({ status: 'skipped', reason: 'report is failed' });
  });

  it('a retryable Gemini error leaves the report "generating" for the retry', async () => {
    const id = await completedScan();
    await scans.requestReport(owner, id);
    const gemini = fakeGemini(async () => {
      throw new GeminiError('GEMINI_UNAVAILABLE', 'Gemini is unavailable (HTTP 503)');
    });
    await expect(run(id, deps({ gemini }))).rejects.toBeInstanceOf(GeminiError);
    expect((await scans.findForReport(id))?.reportStatus).toBe('generating');
    expect((await run(id, deps({ gemini }), FINAL)).status).toBe('completed');
    expect((await scans.findForReport(id))?.report?.fallbackReason).toBe('AI_ERROR');
  });

  it('history lists never include the report', async () => {
    const id = await completedScan();
    await scans.requestReport(owner, id);
    await run(id);
    const page = await scans.list(owner, { limit: 10 });
    expect(page.items[0]).not.toHaveProperty('report');
    expect(page.items[0]?.reportStatus).toBe('completed');
  });
});
