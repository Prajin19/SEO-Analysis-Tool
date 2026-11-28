import type { ScanResult } from '@seo/shared';
import { ObjectId } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureScanIndexes, SCANS_COLLECTION } from '../../src/db/mongo.js';
import {
  createScanRepository,
  type Owner,
  type ScanRepository,
} from '../../src/models/scanRepository.js';
import {
  INTERRUPTED_SCAN_ERROR,
  markInterruptedScans,
} from '../../src/services/interruptedScanCleanup.js';
import {
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryMongo,
  type MemoryMongo,
} from '../helpers/memoryMongo.js';

const RESULT = { note: 'stub result' } as unknown as ScanResult;
/** The logged-in user in these tests (scans always belong to a real user). */
const OWNER: Owner = { userId: new ObjectId() };
const OTHER_USER: Owner = { userId: new ObjectId() };

describe('markInterruptedScans (in-memory MongoDB)', () => {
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

  const insert = (owner: Owner = OWNER) =>
    repo.insertRunning(owner, { url: 'https://example.com/', hostname: 'example.com' });

  it('changes only running scans, for every owner, and leaves finished scans exactly as they were', async () => {
    const runningMine = await insert(OWNER);
    const runningTheirs = await insert(OTHER_USER);
    const completed = await insert();
    await repo.markCompleted(OWNER, completed._id, RESULT);
    const failed = await insert();
    await repo.markFailed(OWNER, failed._id, { code: 'TIMEOUT', message: 'timed out' });

    const finishedBefore = await mongo.db
      .collection(SCANS_COLLECTION)
      .find({ _id: { $in: [completed._id, failed._id] } })
      .toArray();

    expect(await markInterruptedScans(repo)).toBe(2);

    for (const [owner, id] of [
      [OWNER, runningMine._id],
      [OTHER_USER, runningTheirs._id],
    ] as const) {
      expect(await repo.findById(owner, id)).toMatchObject({
        scanStatus: 'failed',
        scanError: INTERRUPTED_SCAN_ERROR,
        result: null,
      });
      expect((await repo.findById(owner, id))?.completedAt).toBeInstanceOf(Date);
    }

    const finishedAfter = await mongo.db
      .collection(SCANS_COLLECTION)
      .find({ _id: { $in: [completed._id, failed._id] } })
      .toArray();
    expect(finishedAfter).toEqual(finishedBefore); // byte-for-byte unchanged
  });

  it('is safe to run again: a second run changes nothing', async () => {
    await insert();
    expect(await markInterruptedScans(repo)).toBe(1);
    expect(await markInterruptedScans(repo)).toBe(0);
  });

  it('returns 0 on an empty collection', async () => {
    expect(await markInterruptedScans(repo)).toBe(0);
  });

  it('uses only the repository system task (no other repository access)', async () => {
    const calls: unknown[] = [];
    await markInterruptedScans({
      failAllRunningScans: (error) => {
        calls.push(error);
        return Promise.resolve(0);
      },
    });
    expect(calls).toEqual([INTERRUPTED_SCAN_ERROR]);
  });
});
