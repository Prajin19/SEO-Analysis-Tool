import { ScanResultSchema, type ScanResult } from '@seo/shared';
import { ObjectId } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureScanIndexes, SCANS_COLLECTION } from '../../src/db/mongo.js';
import { AppError } from '../../src/lib/errors.js';
import {
  ANONYMOUS_OWNER,
  createScanRepository,
  type Owner,
  type ScanRepository,
} from '../../src/models/scanRepository.js';
import { createSafeHttp, type SafeHttpClient } from '../../src/net/safeHttp.js';
import {
  createScanService,
  UNEXPECTED_SCAN_ERROR,
  type ScanFunction,
} from '../../src/services/scanService.js';
import {
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryMongo,
  type MemoryMongo,
} from '../helpers/memoryMongo.js';
import { startTestServer, stubResolver, type TestServer } from '../net/testServer.js';

const URL_ = 'https://www.example.com/page';
const RESULT = { url: URL_, note: 'stub result' } as unknown as ScanResult;
const OTHER_USER: Owner = { userId: new ObjectId() };

/** The HTTP client is only used by the real scanner; stub-scanner tests never call it. */
const unusedHttp = {
  request: () => Promise.reject(new Error('not used')),
  close: () => Promise.resolve(),
  destroy: () => Promise.resolve(),
} as SafeHttpClient;

describe('scanService (in-memory MongoDB)', () => {
  let mongo: MemoryMongo;
  let repo: ScanRepository;

  beforeAll(async () => {
    mongo = await startMemoryMongo();
    await ensureScanIndexes(mongo.db);
    repo = createScanRepository(mongo.db);
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

  afterAll(() => mongo?.stop());

  beforeEach(async () => {
    await mongo.db.collection(SCANS_COLLECTION).deleteMany({});
  });

  const service = (
    scan: ScanFunction,
    overrides: Partial<ScanRepository> = {},
    logError = vi.fn(),
  ) => createScanService({ repo: { ...repo, ...overrides }, http: unusedHttp, scan, logError });

  const runningCount = () =>
    mongo.db.collection(SCANS_COLLECTION).countDocuments({ scanStatus: 'running' });

  describe('createScan: scanning outcomes are stored', () => {
    it('stores and returns a completed scan with its result', async () => {
      const scan = vi.fn<ScanFunction>().mockResolvedValue(RESULT);
      const doc = await service(scan).createScan(ANONYMOUS_OWNER, URL_);

      expect(scan).toHaveBeenCalledWith(unusedHttp, URL_);
      expect(doc).toMatchObject({
        url: URL_,
        hostname: 'www.example.com',
        userId: null,
        scanStatus: 'completed',
        scanError: null,
        reportStatus: null,
        result: RESULT,
      });
      expect(doc.completedAt).toBeInstanceOf(Date);
      expect(await repo.findById(ANONYMOUS_OWNER, doc._id)).toEqual(doc); // what is stored
    });

    it('stores a classified scanner error (AppError) as a failed scan with its code', async () => {
      const scan: ScanFunction = () =>
        Promise.reject(new AppError('TIMEOUT', 'The request timed out'));
      const doc = await service(scan).createScan(ANONYMOUS_OWNER, URL_);
      expect(doc).toMatchObject({
        scanStatus: 'failed',
        scanError: { code: 'TIMEOUT', message: 'The request timed out' },
        result: null,
      });
    });

    it('finds an AppError wrapped as the cause of another error', async () => {
      const scan: ScanFunction = () =>
        Promise.reject(new Error('wrapper', { cause: new AppError('NOT_HTML', 'Not HTML') }));
      const doc = await service(scan).createScan(ANONYMOUS_OWNER, URL_);
      expect(doc.scanError).toEqual({ code: 'NOT_HTML', message: 'Not HTML' });
    });

    it.each([
      ['a TypeError (a bug)', new TypeError('Cannot read properties of undefined (secret detail)')],
      ['a non-Error value', 'something odd'],
    ])('stores %s as INTERNAL_ERROR with a generic message, and logs it', async (_l, thrown) => {
      const logError = vi.fn();
      const scan: ScanFunction = () => Promise.reject(thrown);
      const doc = await service(scan, {}, logError).createScan(ANONYMOUS_OWNER, URL_);

      expect(doc.scanStatus).toBe('failed');
      expect(doc.scanError).toEqual(UNEXPECTED_SCAN_ERROR);
      expect(JSON.stringify(doc)).not.toContain('secret detail');
      expect(logError).toHaveBeenCalledWith('Unexpected error while scanning', thrown);
    });

    it('records the owner', async () => {
      const doc = await service(() => Promise.resolve(RESULT)).createScan(OTHER_USER, URL_);
      expect(doc.userId?.equals(OTHER_USER.userId as ObjectId)).toBe(true);
    });
  });

  describe('createScan: persistence failures are NOT turned into failed scans', () => {
    it('surfaces a database error from markCompleted unchanged and does not call markFailed', async () => {
      const dbError = new Error('connection to MongoDB lost');
      const markFailed = vi.fn<ScanRepository['markFailed']>();
      const svc = service(() => Promise.resolve(RESULT), {
        markCompleted: () => Promise.reject(dbError),
        markFailed,
      });

      await expect(svc.createScan(ANONYMOUS_OWNER, URL_)).rejects.toBe(dbError);
      expect(markFailed).not.toHaveBeenCalled();
      // The scan was not misclassified: it stays running (startup cleanup handles it).
      const [stored] = await mongo.db.collection(SCANS_COLLECTION).find().toArray();
      expect(stored).toMatchObject({ scanStatus: 'running', scanError: null });
    });

    it('surfaces a database error from markFailed unchanged', async () => {
      const dbError = new Error('write concern timeout');
      const svc = service(() => Promise.reject(new AppError('TIMEOUT', 't')), {
        markFailed: () => Promise.reject(dbError),
      });
      await expect(svc.createScan(ANONYMOUS_OWNER, URL_)).rejects.toBe(dbError);
    });

    it.each([
      ['markCompleted', () => Promise.resolve(RESULT)],
      ['markFailed', () => Promise.reject(new AppError('TIMEOUT', 't'))],
    ] as const)('raises SCAN_STATE_CONFLICT when %s updates nothing', async (method, scan) => {
      const svc = service(scan, { [method]: () => Promise.resolve(false) });
      await expect(svc.createScan(ANONYMOUS_OWNER, URL_)).rejects.toMatchObject({
        code: 'SCAN_STATE_CONFLICT',
        details: { scanId: expect.stringMatching(/^[0-9a-f]{24}$/) as unknown },
      });
    });

    it('does not run the scan if the scan record cannot be created', async () => {
      const scan = vi.fn<ScanFunction>();
      const svc = service(scan, { insertRunning: () => Promise.reject(new Error('db down')) });
      await expect(svc.createScan(ANONYMOUS_OWNER, URL_)).rejects.toThrow('db down');
      expect(scan).not.toHaveBeenCalled();
    });
  });

  describe('createScan: input', () => {
    it.each(['not a url', 'ftp://example.com/', '/relative'])(
      'rejects %j with VALIDATION_ERROR and stores nothing',
      async (url) => {
        const scan = vi.fn<ScanFunction>();
        await expect(service(scan).createScan(ANONYMOUS_OWNER, url)).rejects.toMatchObject({
          code: 'VALIDATION_ERROR',
        });
        expect(scan).not.toHaveBeenCalled();
        expect(await mongo.db.collection(SCANS_COLLECTION).countDocuments()).toBe(0);
      },
    );
  });

  it('leaves no scan running after a mix of outcomes', async () => {
    const outcomes: ScanFunction[] = [
      () => Promise.resolve(RESULT),
      () => Promise.reject(new AppError('BLOCKED_ADDRESS', 'blocked')),
      () => Promise.reject(new TypeError('bug')),
      () => Promise.reject(new AppError('NOT_HTML', 'not html')),
    ];
    for (const scan of outcomes) await service(scan).createScan(ANONYMOUS_OWNER, URL_);
    expect(await runningCount()).toBe(0);
  });

  describe('getScan / listScans', () => {
    it("returns the owner's scan and NOT_FOUND for anyone else", async () => {
      const doc = await service(() => Promise.resolve(RESULT)).createScan(ANONYMOUS_OWNER, URL_);
      const svc = service(vi.fn());
      expect((await svc.getScan(ANONYMOUS_OWNER, doc._id))._id.equals(doc._id)).toBe(true);
      await expect(svc.getScan(OTHER_USER, doc._id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(svc.getScan(ANONYMOUS_OWNER, new ObjectId())).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });

    it('lists through the repository, scoped to the owner', async () => {
      const ok = service(() => Promise.resolve(RESULT));
      await ok.createScan(ANONYMOUS_OWNER, URL_);
      await ok.createScan(OTHER_USER, URL_);
      const page = await ok.listScans(ANONYMOUS_OWNER, { limit: 10 });
      expect(page.items).toHaveLength(1);
      expect(page.items[0]).not.toHaveProperty('result');
    });
  });

  describe('with the real runScan() against a local server', () => {
    let server: TestServer;
    let http: SafeHttpClient;
    let base: string;

    beforeAll(async () => {
      server = await startTestServer({
        '/page': (_req, res) =>
          res
            .writeHead(200, { 'Content-Type': 'text/html' })
            .end('<html lang="en"><head><title>Real scan</title></head><body></body></html>'),
        '/json': (_req, res) =>
          res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}'),
      });
      base = `http://site.test:${server.port}`;
      http = createSafeHttp({
        isAllowedAddress: (ip) => ip === '127.0.0.1',
        allowedPorts: [server.port],
        resolveAll: stubResolver({ 'site.test': ['127.0.0.1'], 'evil.test': ['10.0.0.1'] }),
      });
    });

    afterAll(async () => {
      await http.close();
      await server.close();
    });

    it('stores a completed scan whose result is valid', async () => {
      const doc = await createScanService({ repo, http }).createScan(
        ANONYMOUS_OWNER,
        `${base}/page`,
      );
      expect(doc.scanStatus).toBe('completed');
      expect(doc.hostname).toBe('site.test');
      expect(ScanResultSchema.safeParse(doc.result).success).toBe(true);
      expect(doc.result?.title.text).toBe('Real scan');
    });

    it.each([
      ['/json', 'NOT_HTML'],
      ['evil', 'BLOCKED_ADDRESS'],
    ])('stores a real scanner failure (%s) with code %s', async (path, code) => {
      const url = path === 'evil' ? `http://evil.test:${server.port}/` : `${base}${path}`;
      const doc = await createScanService({ repo, http }).createScan(ANONYMOUS_OWNER, url);
      expect(doc).toMatchObject({ scanStatus: 'failed', scanError: { code }, result: null });
    });
  });
});
