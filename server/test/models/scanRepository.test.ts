import type { ScanResult } from '@seo/shared';
import { ObjectId } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureScanIndexes, SCANS_COLLECTION } from '../../src/db/mongo.js';
import {
  ANONYMOUS_OWNER,
  createScanRepository,
  parseObjectId,
  type Owner,
  type ScanRepository,
} from '../../src/models/scanRepository.js';
import {
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryMongo,
  type MemoryMongo,
} from '../helpers/memoryMongo.js';

/** A stand-in result; the repository stores it as-is (runScan has already validated it). */
const RESULT = { url: 'https://example.com/', note: 'stored as-is' } as unknown as ScanResult;
const OTHER_USER: Owner = { userId: new ObjectId() };
const FIXED_TIME = new Date('2026-11-28T10:00:00.000Z');

describe('scanRepository (in-memory MongoDB)', () => {
  let mongo: MemoryMongo;
  let repo: ScanRepository;

  beforeAll(async () => {
    mongo = await startMemoryMongo();
    await ensureScanIndexes(mongo.db);
    // A fixed clock: every scan gets the same timestamp, so ordering can't rely on time.
    repo = createScanRepository(mongo.db, { now: () => FIXED_TIME });
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

  afterAll(() => mongo?.stop());

  beforeEach(async () => {
    await mongo.db.collection(SCANS_COLLECTION).deleteMany({});
  });

  const insert = (owner: Owner = ANONYMOUS_OWNER, hostname = 'example.com') =>
    repo.insertRunning(owner, { url: `https://${hostname}/`, hostname });

  describe('insertRunning', () => {
    it('stores a running scan for the owner, with every later field empty', async () => {
      const doc = await insert(ANONYMOUS_OWNER, 'Example.COM');
      expect(await mongo.db.collection(SCANS_COLLECTION).findOne({ _id: doc._id })).toEqual({
        _id: doc._id,
        userId: null,
        url: 'https://Example.COM/',
        hostname: 'example.com',
        scanStatus: 'running',
        scanError: null,
        reportStatus: null,
        result: null,
        createdAt: FIXED_TIME,
        startedAt: FIXED_TIME,
        completedAt: null,
      });
    });

    it('records a real owner when one is given', async () => {
      const doc = await insert(OTHER_USER);
      expect(doc.userId?.equals(OTHER_USER.userId as ObjectId)).toBe(true);
    });
  });

  describe('findById', () => {
    it("finds the owner's scan", async () => {
      const doc = await insert();
      expect((await repo.findById(ANONYMOUS_OWNER, doc._id))?._id.equals(doc._id)).toBe(true);
    });

    it("never returns another owner's scan, in either direction", async () => {
      const mine = await insert(ANONYMOUS_OWNER);
      const theirs = await insert(OTHER_USER);
      expect(await repo.findById(ANONYMOUS_OWNER, theirs._id)).toBeNull();
      expect(await repo.findById(OTHER_USER, mine._id)).toBeNull();
    });

    it('returns null for an unknown id', async () => {
      expect(await repo.findById(ANONYMOUS_OWNER, new ObjectId())).toBeNull();
    });
  });

  describe('markCompleted / markFailed', () => {
    it('moves a running scan to completed with its result', async () => {
      const doc = await insert();
      expect(await repo.markCompleted(ANONYMOUS_OWNER, doc._id, RESULT)).toBe(true);
      expect(await repo.findById(ANONYMOUS_OWNER, doc._id)).toMatchObject({
        scanStatus: 'completed',
        result: RESULT,
        scanError: null,
        completedAt: FIXED_TIME,
      });
    });

    it('moves a running scan to failed with its error', async () => {
      const doc = await insert();
      const error = { code: 'TIMEOUT', message: 'The request timed out' };
      expect(await repo.markFailed(ANONYMOUS_OWNER, doc._id, error)).toBe(true);
      expect(await repo.findById(ANONYMOUS_OWNER, doc._id)).toMatchObject({
        scanStatus: 'failed',
        scanError: error,
        result: null,
        completedAt: FIXED_TIME,
      });
    });

    it("does not touch another owner's scan", async () => {
      const theirs = await insert(OTHER_USER);
      expect(await repo.markCompleted(ANONYMOUS_OWNER, theirs._id, RESULT)).toBe(false);
      expect(await repo.markFailed(ANONYMOUS_OWNER, theirs._id, { code: 'X', message: 'y' })).toBe(
        false,
      );
      expect((await repo.findById(OTHER_USER, theirs._id))?.scanStatus).toBe('running');
    });

    it('never overwrites a scan that has already finished', async () => {
      const doc = await insert();
      await repo.markCompleted(ANONYMOUS_OWNER, doc._id, RESULT);
      expect(await repo.markFailed(ANONYMOUS_OWNER, doc._id, { code: 'X', message: 'y' })).toBe(
        false,
      );
      expect((await repo.findById(ANONYMOUS_OWNER, doc._id))?.scanStatus).toBe('completed');
    });

    it('returns false for an unknown id', async () => {
      expect(await repo.markCompleted(ANONYMOUS_OWNER, new ObjectId(), RESULT)).toBe(false);
    });
  });

  describe('list', () => {
    it('returns summaries without the result, newest first', async () => {
      const first = await insert();
      const second = await insert();
      await repo.markCompleted(ANONYMOUS_OWNER, second._id, RESULT);

      const { items, nextCursor } = await repo.list(ANONYMOUS_OWNER, { limit: 10 });
      expect(items.map((s) => s._id.toHexString())).toEqual([
        second._id.toHexString(),
        first._id.toHexString(),
      ]);
      for (const item of items) expect(item).not.toHaveProperty('result');
      expect(nextCursor).toBeNull();
    });

    it("lists only the owner's scans", async () => {
      await insert(ANONYMOUS_OWNER);
      await insert(OTHER_USER);
      await insert(OTHER_USER);
      expect((await repo.list(ANONYMOUS_OWNER, { limit: 10 })).items).toHaveLength(1);
      expect((await repo.list(OTHER_USER, { limit: 10 })).items).toHaveLength(2);
    });

    it('filters by hostname, case-insensitively, within the owner', async () => {
      await insert(ANONYMOUS_OWNER, 'a.test');
      await insert(ANONYMOUS_OWNER, 'b.test');
      await insert(OTHER_USER, 'a.test');
      const { items } = await repo.list(ANONYMOUS_OWNER, { limit: 10, hostname: 'A.TEST' });
      expect(items.map((s) => s.hostname)).toEqual(['a.test']);
    });

    it('returns an empty page when there are no scans', async () => {
      expect(await repo.list(ANONYMOUS_OWNER, { limit: 10 })).toEqual({
        items: [],
        nextCursor: null,
      });
    });

    it.each([0, -1, 1.5, 101])('rejects an invalid limit (%s)', async (limit) => {
      await expect(repo.list(ANONYMOUS_OWNER, { limit })).rejects.toThrow(RangeError);
    });

    describe('cursor pagination', () => {
      async function collectAll(limit: number, hostname?: string) {
        const pages: string[][] = [];
        let cursor: ObjectId | undefined;
        for (;;) {
          const page = await repo.list(ANONYMOUS_OWNER, { limit, cursor, hostname });
          pages.push(page.items.map((s) => s._id.toHexString()));
          if (page.nextCursor === null) return pages;
          cursor = page.nextCursor;
        }
      }

      it('walks every scan exactly once, in a stable order, even with identical timestamps', async () => {
        const ids: string[] = [];
        for (let i = 0; i < 25; i++) ids.push((await insert())._id.toHexString());
        const newestFirst = [...ids].reverse();

        const pages = await collectAll(10);
        expect(pages.map((p) => p.length)).toEqual([10, 10, 5]);
        expect(pages.flat()).toEqual(newestFirst); // same order, no duplicates, none missing
        expect(await collectAll(10)).toEqual(pages); // deterministic: repeated walks agree
      });

      it('ends with nextCursor null when the last page is exactly full', async () => {
        for (let i = 0; i < 20; i++) await insert();
        const pages = await collectAll(10);
        expect(pages.map((p) => p.length)).toEqual([10, 10]);
      });

      it('handles a page size of 1', async () => {
        for (let i = 0; i < 3; i++) await insert();
        expect((await collectAll(1)).map((p) => p.length)).toEqual([1, 1, 1]);
      });

      it('does not duplicate or skip older scans when new scans arrive between pages', async () => {
        const older: string[] = [];
        for (let i = 0; i < 6; i++) older.push((await insert())._id.toHexString());

        const page1 = await repo.list(ANONYMOUS_OWNER, { limit: 3 });
        await insert(); // a new scan arrives while the user is paging
        await insert();
        const page2 = await repo.list(ANONYMOUS_OWNER, {
          limit: 3,
          cursor: page1.nextCursor ?? undefined,
        });

        const seen = [...page1.items, ...page2.items].map((s) => s._id.toHexString());
        expect(seen).toEqual([...older].reverse());
        expect(page2.nextCursor).toBeNull();
      });

      it('paginates within a hostname filter', async () => {
        for (let i = 0; i < 5; i++) {
          await insert(ANONYMOUS_OWNER, 'a.test');
          await insert(ANONYMOUS_OWNER, 'b.test');
        }
        const pages = await collectAll(2, 'a.test');
        expect(pages.flat()).toHaveLength(5);
        expect(new Set(pages.flat()).size).toBe(5);
      });
    });
  });

  describe('failAllRunningScans (system task)', () => {
    it('fails running scans of every owner and leaves finished scans alone', async () => {
      const running1 = await insert(ANONYMOUS_OWNER);
      const running2 = await insert(OTHER_USER);
      const done = await insert();
      await repo.markCompleted(ANONYMOUS_OWNER, done._id, RESULT);

      const error = { code: 'INTERRUPTED', message: 'The server stopped before the scan finished' };
      expect(await repo.failAllRunningScans(error)).toBe(2);

      expect(await repo.findById(ANONYMOUS_OWNER, running1._id)).toMatchObject({
        scanStatus: 'failed',
        scanError: error,
        completedAt: FIXED_TIME,
      });
      expect((await repo.findById(OTHER_USER, running2._id))?.scanStatus).toBe('failed');
      expect((await repo.findById(ANONYMOUS_OWNER, done._id))?.scanStatus).toBe('completed');
    });

    it('returns 0 when nothing is running', async () => {
      expect(await repo.failAllRunningScans({ code: 'INTERRUPTED', message: 'x' })).toBe(0);
    });
  });
});

describe('parseObjectId', () => {
  it('accepts a 24-character hex id', () => {
    expect(parseObjectId('665f1c2e9b1d4a0012345678')?.toHexString()).toBe(
      '665f1c2e9b1d4a0012345678',
    );
  });

  it.each(['', 'not-an-id', '665f1c2e9b1d4a001234567', 'aaaaaaaaaaaa', '665f1c2e9b1d4a00123456zz'])(
    'rejects %j (including 12-character strings the driver would accept)',
    (value) => {
      expect(parseObjectId(value)).toBeNull();
    },
  );
});
