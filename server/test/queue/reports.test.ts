import { randomUUID } from 'node:crypto';
import { UnrecoverableError } from 'bullmq';
import { ObjectId } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureScanIndexes, SCANS_COLLECTION } from '../../src/db/mongo.js';
import {
  createScanRepository,
  type Owner,
  type ScanRepository,
} from '../../src/models/scanRepository.js';
import {
  connectReports,
  handleReportJob,
  REPORT_JOB,
  reportJobId,
  type ConnectedReports,
  type ReportJobHandlerDeps,
} from '../../src/queue/reports.js';
import { closeRedis, connectRedis, createRedis } from '../../src/queue/redis.js';
import { aiQuotaKey, createAiQuota } from '../../src/report/aiQuota.js';
import { GeminiError, type GeminiClient } from '../../src/report/geminiClient.js';
import type { ProcessReportDeps } from '../../src/report/generateReport.js';
import {
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryMongo,
  type MemoryMongo,
} from '../helpers/memoryMongo.js';
import { assertLocalRedisUrl, TEST_REDIS_URL } from '../helpers/redis.js';
import { resultWithIssues } from '../helpers/scanResult.js';

const SCAN_HEX = '665f1c2e9b1d4a0012345678';
const ANSWER = {
  summary: 'Fix the broken link first.',
  items: [
    {
      section: 'links',
      priority: 'high',
      title: 'Broken link',
      explanation: 'Dead end.',
      fix: 'Update it.',
    },
  ],
};

describe('handleReportJob: job validation and the final attempt (no Redis needed)', () => {
  function setup(processResult: () => Promise<unknown>) {
    const scans = {
      findForReport: vi.fn(processResult),
      markReportFailed: vi.fn(async () => true),
    } as unknown as ScanRepository;
    const deps: ReportJobHandlerDeps = {
      report: {
        scans,
        gemini: null,
        reserveAiCall: async () => true,
        logError: vi.fn(),
        now: () => new Date(),
      } as ProcessReportDeps,
      log: vi.fn(),
    };
    return { deps, scans };
  }
  const job = (overrides: Record<string, unknown> = {}) => ({
    id: reportJobId(SCAN_HEX),
    name: REPORT_JOB,
    data: { scanId: SCAN_HEX },
    attemptsMade: 0,
    opts: { attempts: 3 },
    ...overrides,
  });

  it.each([
    ['an unknown job name', { name: 'other' }],
    ['a malformed scan id', { data: { scanId: 'nope' } }],
    ['a job id that does not match the scan', { id: 'report-665f1c2e9b1d4a0000000000' }],
  ])('%s is not retried', async (_name, overrides) => {
    const { deps } = setup(async () => null);
    await expect(handleReportJob(job(overrides), deps)).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('a database error is retried while attempts remain, without marking the report failed', async () => {
    const { deps, scans } = setup(async () => {
      throw new Error('db down');
    });
    await expect(handleReportJob(job(), deps)).rejects.toThrow('db down');
    expect(scans.markReportFailed).not.toHaveBeenCalled();
  });

  it('on the final attempt it marks the report failed and stops retrying', async () => {
    const { deps, scans } = setup(async () => {
      throw new Error('db down');
    });
    await expect(handleReportJob(job({ attemptsMade: 2 }), deps)).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(scans.markReportFailed).toHaveBeenCalledWith(new ObjectId(SCAN_HEX));
  });

  it('logs the outcome of a skipped job', async () => {
    const { deps } = setup(async () => null);
    await expect(handleReportJob(job(), deps)).resolves.toEqual({
      status: 'skipped',
      reason: 'scan not found',
    });
    expect(deps.log).toHaveBeenCalledWith(
      `Report job report-${SCAN_HEX}: skipped (scan not found)`,
    );
  });
});

describe.skipIf(!TEST_REDIS_URL)('report queue (local Redis + in-memory MongoDB)', () => {
  let mongo: MemoryMongo;
  let scans: ScanRepository;
  let reports: ConnectedReports | undefined;
  const owner: Owner = { userId: new ObjectId() };
  const logError = vi.fn();
  const log = vi.fn();

  beforeAll(async () => {
    assertLocalRedisUrl(TEST_REDIS_URL!);
    mongo = await startMemoryMongo();
    await ensureScanIndexes(mongo.db);
    scans = createScanRepository(mongo.db);
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

  afterAll(async () => {
    await mongo?.stop();
  });

  beforeEach(async () => {
    await reports?.close();
    reports = undefined;
    await mongo.db.collection(SCANS_COLLECTION).deleteMany({});
  });

  afterAll(async () => {
    await reports?.close();
  });

  async function pendingScan(): Promise<ObjectId> {
    const result = resultWithIssues();
    const doc = await scans.insertRunning(owner, { url: result.url, hostname: 'example.com' });
    await scans.markCompleted(owner, doc._id, result);
    await scans.requestReport(owner, doc._id);
    return doc._id;
  }

  async function start(generateJson: GeminiClient['generateJson'] | null, dailyCap = 10) {
    reports = await connectReports({
      db: mongo.db,
      options: {
        redisUrl: TEST_REDIS_URL!,
        gemini: generateJson ? { apiKey: 'unused', model: 'gemini-test' } : null,
        dailyCap,
        createGemini: () => ({ model: 'gemini-test', generateJson: generateJson! }),
        backoffMs: 50,
        workerOptions: { limiter: { max: 100, duration: 1_000 }, drainDelay: 1 },
        keyPrefix: `test-reports-${randomUUID()}`,
      },
      log,
      logError,
    });
    await reports.start();
    return reports;
  }

  const reportOf = async (id: ObjectId) => (await scans.findForReport(id))?.report;
  const waitForReport = (id: ObjectId) =>
    vi.waitFor(
      async () => {
        const report = await reportOf(id);
        if (!report) throw new Error('no report yet');
        return report;
      },
      { timeout: 10_000, interval: 50 },
    );

  it('an enqueued scan gets an AI report', async () => {
    const running = await start(async () => ANSWER);
    const id = await pendingScan();
    await running.enqueue(id);
    await running.enqueue(id); // same job id: added once
    expect(await waitForReport(id)).toMatchObject({ source: 'ai', model: 'gemini-test' });
  });

  it('retries a temporary Gemini error, then succeeds', async () => {
    let calls = 0;
    const running = await start(async () => {
      if (++calls === 1) throw new GeminiError('GEMINI_UNAVAILABLE', 'unavailable');
      return ANSWER;
    });
    const id = await pendingScan();
    await running.enqueue(id);
    expect(await waitForReport(id)).toMatchObject({ source: 'ai' });
    expect(calls).toBe(2);
  });

  it('falls back to the rules report when Gemini keeps failing', async () => {
    const running = await start(async () => {
      throw new GeminiError('GEMINI_UNAVAILABLE', 'unavailable');
    });
    const id = await pendingScan();
    await running.enqueue(id);
    expect(await waitForReport(id)).toMatchObject({ source: 'rules', fallbackReason: 'AI_ERROR' });
  });

  it('without a Gemini key every report is the rules report', async () => {
    const running = await start(null);
    const id = await pendingScan();
    await running.enqueue(id);
    expect(await waitForReport(id)).toMatchObject({ fallbackReason: 'AI_DISABLED' });
  });

  it('queues reports left open by a previous run when it starts', async () => {
    const id = await pendingScan(); // pending, but its job was never queued
    await start(async () => ANSWER);
    expect(await waitForReport(id)).toMatchObject({ source: 'ai' });
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/1 open report\(s\) queued/));
  });
});

describe.skipIf(!TEST_REDIS_URL)('AI daily cap (local Redis)', () => {
  it('allows exactly dailyCap calls per UTC day, in a counter that expires', async () => {
    const redis = createRedis(TEST_REDIS_URL!, { logError: () => {} });
    await connectRedis(redis);
    try {
      const prefix = `test-quota-${randomUUID()}:`;
      const now = new Date('2026-12-11T23:59:00.000Z');
      const reserve = createAiQuota(redis, { dailyCap: 2, keyPrefix: prefix, now: () => now });
      expect(await Promise.all([reserve(), reserve(), reserve()])).toEqual([true, true, false]);
      const key = aiQuotaKey(now, prefix);
      expect(key).toBe(`${prefix}gemini-calls:2026-12-11`);
      expect(await redis.get(key)).toBe('2');
      expect(await redis.pttl(key)).toBeGreaterThan(0);
      await redis.del(key);
    } finally {
      await closeRedis(redis);
    }
  });
});
