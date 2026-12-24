import { randomUUID } from 'node:crypto';
import { UnrecoverableError } from 'bullmq';
import { ObjectId } from 'mongodb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureRankIndexes, KEYWORDS_COLLECTION, SCANS_COLLECTION } from '../../src/db/mongo.js';
import { createKeywordRepository } from '../../src/models/keywordRepository.js';
import { createScanRepository, type Owner } from '../../src/models/scanRepository.js';
import {
  connectPageScans,
  handlePageScanJob,
  PAGE_SCAN_JOB,
  pageScanJobId,
  type ConnectedPageScans,
} from '../../src/queue/pageScans.js';
import { closeRedis, connectRedis, createRedis } from '../../src/queue/redis.js';
import {
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryMongo,
  type MemoryMongo,
} from '../helpers/memoryMongo.js';
import { assertLocalRedisUrl, TEST_REDIS_URL } from '../helpers/redis.js';
import { perfectResult } from '../helpers/scanResult.js';

const USER_HEX = '665f1c2e9b1d4a0012345678';
const URL_A = 'https://example.com/a';
const DAY = '2026-12-24';

describe('pageScanJobId', () => {
  it('is the same for one user, page and day, different otherwise, and has no colon', () => {
    const id = pageScanJobId(USER_HEX, URL_A, DAY);
    expect(pageScanJobId(USER_HEX, URL_A, DAY)).toBe(id);
    const others = [
      pageScanJobId('665f1c2e9b1d4a0000000000', URL_A, DAY),
      pageScanJobId(USER_HEX, 'https://example.com/b', DAY),
      pageScanJobId(USER_HEX, URL_A, '2026-12-25'),
    ];
    expect(new Set([id, ...others]).size).toBe(4);
    expect(id).not.toContain(':');
  });
});

describe('handlePageScanJob (no Redis needed)', () => {
  function setup({ linked = true, scannedToday = false } = {}) {
    const deps = {
      isPageLinked: vi.fn(async () => linked),
      hasCompletedScanSince: vi.fn(async () => scannedToday),
      createScan: vi.fn(async () => ({ scanStatus: 'completed' as const })),
      now: () => new Date(`${DAY}T01:00:00.000Z`),
      log: vi.fn(),
    };
    return deps;
  }
  const job = (overrides: Record<string, unknown> = {}) => ({
    id: pageScanJobId(USER_HEX, URL_A, DAY),
    name: PAGE_SCAN_JOB,
    data: { userId: USER_HEX, url: URL_A, day: DAY },
    ...overrides,
  });
  const owner = { userId: new ObjectId(USER_HEX) };

  it('scans the page for its owner', async () => {
    const deps = setup();
    await expect(handlePageScanJob(job(), deps)).resolves.toBe('completed');
    expect(deps.createScan).toHaveBeenCalledExactlyOnceWith(owner, URL_A);
    expect(deps.hasCompletedScanSince).toHaveBeenCalledWith(
      owner,
      URL_A,
      new Date(`${DAY}T00:00:00.000Z`),
    );
  });

  it.each([
    ['the page is no longer linked', setup({ linked: false }), job()],
    ['the page was already scanned today', setup({ scannedToday: true }), job()],
    [
      'the job’s day is over: missed days are never made up',
      setup(),
      job({
        id: pageScanJobId(USER_HEX, URL_A, '2026-12-23'),
        data: { userId: USER_HEX, url: URL_A, day: '2026-12-23' },
      }),
    ],
  ])('skips when %s', async (_name, deps, given) => {
    await expect(handlePageScanJob(given, deps)).resolves.toBe('skipped');
    expect(deps.createScan).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown job name', { name: 'other' }],
    ['missing data', { data: null }],
    ['a malformed user id', { data: { userId: 'nope', url: URL_A, day: DAY } }],
    ['an id that doesn’t match its data', { id: 'page-1' }],
  ])('%s is not retried', async (_name, overrides) => {
    await expect(handlePageScanJob(job(overrides), setup())).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });

  it('lets a database error through, so the job is retried', async () => {
    const deps = setup();
    deps.createScan.mockRejectedValue(new Error('db down'));
    await expect(handlePageScanJob(job(), deps)).rejects.toThrow('db down');
  });
});

describe.skipIf(!TEST_REDIS_URL)('page scan queue (local Redis + in-memory MongoDB)', () => {
  let mongo: MemoryMongo;
  const prefix = `test-pages-${randomUUID()}`;
  const alice: Owner = { userId: new ObjectId() };
  const bob: Owner = { userId: new ObjectId() };
  let open: ConnectedPageScans[] = [];
  let runs = 0;

  beforeAll(async () => {
    assertLocalRedisUrl(TEST_REDIS_URL!);
    mongo = await startMemoryMongo();
    await ensureRankIndexes(mongo.db);
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);
  afterAll(async () => {
    const redis = createRedis(TEST_REDIS_URL!);
    await connectRedis(redis);
    const keys = await redis.keys(`${prefix}*`);
    if (keys.length > 0) await redis.del(...keys);
    await closeRedis(redis);
    await mongo?.stop();
  });
  beforeEach(async () => {
    runs++;
    await mongo.db.collection(KEYWORDS_COLLECTION).deleteMany({});
    await mongo.db.collection(SCANS_COLLECTION).deleteMany({});
  });
  afterEach(async () => {
    await Promise.all(open.map((pages) => pages.close()));
    open = [];
  });

  async function connect(now: () => Date = () => new Date()) {
    const scans = createScanRepository(mongo.db, { now });
    const createScan = vi.fn(async (owner: Owner, url: string) => {
      const doc = await scans.insertRunning(owner, { url, hostname: 'example.com' });
      await scans.markCompleted(owner, doc._id, perfectResult());
      return { scanStatus: 'completed' as const };
    });
    const logError = vi.fn();
    const pages = await connectPageScans({
      db: mongo.db,
      options: {
        redisUrl: TEST_REDIS_URL!,
        now,
        backoffMs: 50,
        keyPrefix: `${prefix}-${runs}`,
        workerOptions: { drainDelay: 1 },
      },
      createScan,
      log: () => {},
      logError,
    });
    open.push(pages);
    return { pages, createScan, logError };
  }
  async function link(owner: Owner, term: string, pageUrl: string | null) {
    const keywords = createKeywordRepository(mongo.db);
    const { _id } = await keywords.create(owner, {
      term,
      targetDomain: 'example.com',
      country: 'us',
    });
    await keywords.setPage(owner, _id, pageUrl);
    return _id;
  }

  it('scans each linked page once a day per user, however many keywords share it', async () => {
    let now = new Date();
    const { pages, createScan } = await connect(() => now);
    await link(alice, 'one', URL_A);
    await link(alice, 'two', URL_A);
    await link(alice, 'three', null);
    await link(bob, 'one', URL_A);

    expect(await pages.tick()).toBe(2);
    await pages.tick();
    await pages.drain();
    await pages.tick();
    await pages.drain();
    expect(createScan.mock.calls.map(([owner]) => owner.userId.toHexString()).sort()).toEqual(
      [alice, bob].map((o) => o.userId.toHexString()).sort(),
    );

    now = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    await pages.tick();
    await pages.drain();
    expect(createScan).toHaveBeenCalledTimes(4);
  });

  it('does not scan a failing page again the same day', async () => {
    const { pages, createScan } = await connect();
    createScan.mockResolvedValue({ scanStatus: 'failed' } as never);
    await link(alice, 'one', URL_A);
    for (let i = 0; i < 2; i++) {
      await pages.tick();
      await pages.drain();
    }
    expect(createScan).toHaveBeenCalledOnce();
  });

  it('retries after a database error', async () => {
    const { pages, createScan } = await connect();
    createScan.mockRejectedValueOnce(new Error('db down'));
    await link(alice, 'one', URL_A);
    await pages.tick();
    await pages.drain();
    expect(createScan).toHaveBeenCalledTimes(2);
  });

  it('start() scans what is due and keeps a daily timer', async () => {
    const { pages, createScan } = await connect();
    await link(alice, 'one', URL_A);
    await pages.start();
    await vi.waitFor(() => expect(createScan).toHaveBeenCalledOnce(), { timeout: 5_000 });
    const [timer] = await pages.queue.getJobSchedulers();
    expect(timer).toMatchObject({ pattern: '10 0 * * *', tz: 'UTC' });
  });
});
