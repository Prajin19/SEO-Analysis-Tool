import {
  SCAN_LIST_LIMITS,
  type ReportStatus,
  type ScanError,
  type ScanResult,
  type ScanStatus,
} from '@seo/shared';
import { ObjectId, type Db, type Filter } from 'mongodb';
import { SCANS_COLLECTION } from '../db/mongo.js';

/**
 * The only code that reads or writes the `scans` collection (the "models" layer).
 *
 * **Ownership:** every method that touches a user's scans takes a required `owner` argument
 * and adds `{ userId: owner.userId }` to its filter through `ownerFilter()`. A scan owned by
 * someone else is therefore invisible: not found, not listed, not updated. Until
 * authentication exists (Milestone 4) every request uses `ANONYMOUS_OWNER` (`userId: null`).
 * The one exception is `failAllRunningScans()`, a system maintenance task that is
 * deliberately not owner-scoped and is named to make that obvious.
 */

/** A scan as stored in MongoDB. */
export interface ScanDocument {
  _id: ObjectId;
  /** Owner of the scan; null until authentication exists. */
  userId: ObjectId | null;
  url: string;
  hostname: string;
  scanStatus: ScanStatus;
  scanError: ScanError | null;
  /** Separate from scanStatus; null until report generation exists (Milestone 6). */
  reportStatus: ReportStatus | null;
  result: ScanResult | null;
  createdAt: Date;
  startedAt: Date;
  completedAt: Date | null;
}

/** A scan without its (large) result, as returned by `list()`. */
export type ScanSummaryDocument = Omit<ScanDocument, 'result'>;

/** Whose data a call may see or change. */
export interface Owner {
  readonly userId: ObjectId | null;
}

/** The owner of every request until authentication exists (Milestone 4). */
export const ANONYMOUS_OWNER: Owner = Object.freeze({ userId: null });

export interface ListOptions {
  /** Page size, 1 to SCAN_LIST_LIMITS.max. */
  limit: number;
  /** Id of the last scan on the previous page; omit for the first page. */
  cursor?: ObjectId;
  /** Only scans for this hostname (compared lowercase). */
  hostname?: string;
}

export interface ScanPage {
  items: ScanSummaryDocument[];
  /** Pass as `cursor` to get the next page; null when there are no more scans. */
  nextCursor: ObjectId | null;
}

export interface ScanRepository {
  insertRunning(owner: Owner, scan: { url: string; hostname: string }): Promise<ScanDocument>;
  /** running → completed. Returns false if no running scan with this id belongs to the owner. */
  markCompleted(owner: Owner, id: ObjectId, result: ScanResult): Promise<boolean>;
  /** running → failed. Returns false if no running scan with this id belongs to the owner. */
  markFailed(owner: Owner, id: ObjectId, error: ScanError): Promise<boolean>;
  findById(owner: Owner, id: ObjectId): Promise<ScanDocument | null>;
  list(owner: Owner, options: ListOptions): Promise<ScanPage>;
  /**
   * SYSTEM TASK, not owner-scoped: marks every scan still `running`, for every user, as
   * failed. Used only by interrupted-scan cleanup at startup. Returns how many changed.
   */
  failAllRunningScans(error: ScanError): Promise<number>;
}

/** Parses a 24-character hex id; anything else (including other ObjectId forms) is null. */
export function parseObjectId(value: string): ObjectId | null {
  return /^[0-9a-f]{24}$/i.test(value) ? new ObjectId(value) : null;
}

function ownerFilter(owner: Owner): Filter<ScanDocument> {
  return { userId: owner.userId };
}

/**
 * @param now Clock used for timestamps; injectable so tests are deterministic.
 */
export function createScanRepository(
  db: Db,
  { now = () => new Date() }: { now?: () => Date } = {},
): ScanRepository {
  const scans = db.collection<ScanDocument>(SCANS_COLLECTION);

  // Status changes only from `running`, so a finished scan can never be overwritten.
  async function finish(
    owner: Owner,
    id: ObjectId,
    update: Pick<ScanDocument, 'scanStatus' | 'result' | 'scanError'>,
  ): Promise<boolean> {
    const { matchedCount } = await scans.updateOne(
      { ...ownerFilter(owner), _id: id, scanStatus: 'running' },
      { $set: { ...update, completedAt: now() } },
    );
    return matchedCount === 1;
  }

  return {
    async insertRunning(owner, { url, hostname }) {
      const timestamp = now();
      const doc: ScanDocument = {
        _id: new ObjectId(),
        userId: owner.userId,
        url,
        hostname: hostname.toLowerCase(),
        scanStatus: 'running',
        scanError: null,
        reportStatus: null,
        result: null,
        createdAt: timestamp,
        startedAt: timestamp,
        completedAt: null,
      };
      await scans.insertOne(doc);
      return doc;
    },

    markCompleted: (owner, id, result) =>
      finish(owner, id, { scanStatus: 'completed', result, scanError: null }),

    markFailed: (owner, id, error) =>
      finish(owner, id, { scanStatus: 'failed', result: null, scanError: error }),

    findById: (owner, id) => scans.findOne({ ...ownerFilter(owner), _id: id }),

    async list(owner, { limit, cursor, hostname }) {
      if (!Number.isInteger(limit) || limit < 1 || limit > SCAN_LIST_LIMITS.max) {
        throw new RangeError(`limit must be an integer from 1 to ${SCAN_LIST_LIMITS.max}`);
      }
      const filter: Filter<ScanDocument> = { ...ownerFilter(owner) };
      if (hostname !== undefined) filter.hostname = hostname.toLowerCase();
      if (cursor !== undefined) filter._id = { $lt: cursor };

      // Sort on the unique _id only: every scan has a distinct position, so pages never
      // overlap or skip a scan, even when many scans share the same timestamp. One extra
      // document is fetched to learn whether another page exists.
      const docs = await scans
        .find(filter, { projection: { result: 0 } })
        .sort({ _id: -1 })
        .limit(limit + 1)
        .toArray();

      const items: ScanSummaryDocument[] = docs.slice(0, limit);
      const hasMore = docs.length > limit;
      return { items, nextCursor: hasMore ? (items.at(-1)?._id ?? null) : null };
    },

    async failAllRunningScans(error) {
      const { modifiedCount } = await scans.updateMany(
        { scanStatus: 'running' },
        { $set: { scanStatus: 'failed', scanError: error, result: null, completedAt: now() } },
      );
      return modifiedCount;
    },
  };
}
