import { ScanSchema } from '@seo/shared';
import type { ObjectId } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { ensureScanIndexes, SCANS_COLLECTION } from '../../src/db/mongo.js';
import { createScanRepository } from '../../src/models/scanRepository.js';
import { createSafeHttp } from '../../src/net/safeHttp.js';
import { AppError } from '../../src/lib/errors.js';
import type { EnqueueReport, ScanFunction } from '../../src/services/scanService.js';
import {
  createTestUser,
  NO_RATE_LIMITS,
  TEST_ORIGIN,
  TEST_SESSION,
  type TestUser,
} from '../helpers/auth.js';
import {
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryMongo,
  type MemoryMongo,
} from '../helpers/memoryMongo.js';
import { resultWithIssues } from '../helpers/scanResult.js';

/** Reports through the API: requested on completion, queued, and returned once stored. */
describe('scan reports via /api/scans (in-memory MongoDB, stub scanner)', () => {
  let mongo: MemoryMongo;
  let alice: TestUser;
  const http = createSafeHttp(); // the stub scanner never uses it
  const logError = vi.fn();

  beforeAll(async () => {
    mongo = await startMemoryMongo();
    await ensureScanIndexes(mongo.db);
    alice = await createTestUser(mongo.db);
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

  afterAll(async () => {
    await http.close();
    await mongo?.stop();
  });

  beforeEach(async () => {
    logError.mockClear();
    await mongo.db.collection(SCANS_COLLECTION).deleteMany({});
  });

  function app(scan: ScanFunction, enqueueReport: EnqueueReport | null) {
    return createApp({
      enqueueRankCheck: null,
      enqueueReport,
      db: mongo.db,
      http,
      session: TEST_SESSION,
      allowedOrigins: [TEST_ORIGIN],
      rateLimits: NO_RATE_LIMITS,
      scan,
      logError,
    });
  }
  const ok: ScanFunction = async () => resultWithIssues();
  const post = (target: ReturnType<typeof app>) =>
    request(target)
      .post('/api/scans')
      .set('Cookie', alice.cookie)
      .set('Origin', TEST_ORIGIN)
      .send({ url: 'https://example.com/' });

  it('a completed scan comes back with reportStatus "pending" and its report job queued', async () => {
    const enqueue = vi.fn<EnqueueReport>(async () => {});
    const res = await post(app(ok, enqueue)).expect(201);
    expect(res.body).toMatchObject({
      scanStatus: 'completed',
      reportStatus: 'pending',
      report: null,
    });
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0]![0].toHexString()).toBe(res.body.id);
  });

  it('a failed scan requests no report', async () => {
    const enqueue = vi.fn<EnqueueReport>(async () => {});
    const failing: ScanFunction = async () => {
      throw new AppError('TIMEOUT', 'The page took too long');
    };
    const res = await post(app(failing, enqueue)).expect(201);
    expect(res.body).toMatchObject({ scanStatus: 'failed', reportStatus: null });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('if the queue is down the scan still succeeds; the report stays pending for the next startup', async () => {
    const enqueue = vi.fn<EnqueueReport>(async () => {
      throw new Error('Redis unreachable');
    });
    const res = await post(app(ok, enqueue)).expect(201);
    expect(res.body.reportStatus).toBe('pending');
    expect(logError).toHaveBeenCalledWith(
      expect.stringMatching(/queued again at startup/),
      expect.any(Error),
    );
    const open = await createScanRepository(mongo.db).findOpenReports(10);
    expect(open.map((id: ObjectId) => id.toHexString())).toEqual([res.body.id]);
  });

  it('without report generation, reportStatus stays null', async () => {
    const res = await post(app(ok, null)).expect(201);
    expect(res.body).toMatchObject({ reportStatus: null, report: null });
  });

  it('GET returns the stored report once it is completed, valid against the shared schema', async () => {
    const target = app(ok, async () => {});
    const { body } = await post(target).expect(201);
    const repo = createScanRepository(mongo.db);
    const id = (await repo.findOpenReports(1))[0]!;
    await repo.markReportGenerating(id);
    await repo.saveReport(id, {
      source: 'rules',
      model: null,
      fallbackReason: 'AI_DISABLED',
      summary: 'SEO score 80/100.',
      items: [],
      generatedAt: new Date('2026-12-11T10:00:00.000Z'),
    });

    const res = await request(target)
      .get(`/api/scans/${body.id}`)
      .set('Cookie', alice.cookie)
      .expect(200);
    expect(ScanSchema.safeParse(res.body).success).toBe(true);
    expect(res.body.reportStatus).toBe('completed');
    expect(res.body.report).toEqual({
      source: 'rules',
      model: null,
      fallbackReason: 'AI_DISABLED',
      summary: 'SEO score 80/100.',
      items: [],
      generatedAt: '2026-12-11T10:00:00.000Z',
    });

    const list = await request(target).get('/api/scans').set('Cookie', alice.cookie).expect(200);
    expect(list.body.items[0]).not.toHaveProperty('report');
  });
});
