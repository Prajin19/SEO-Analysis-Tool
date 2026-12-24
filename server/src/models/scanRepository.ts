import {
  SCAN_LIST_LIMITS,
  type Report,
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
 * someone else is therefore invisible: not found, not listed, not updated. The owner is
 * always the logged-in user (see requireAuth). The one exception is `failAllRunningScans()`,
 * a system maintenance task that is deliberately not owner-scoped and is named to make that
 * obvious.
 */

/** A scan as stored in MongoDB. */
export interface ScanDocument {
  _id: ObjectId;
  /**
   * The user who created the scan. New scans always have one. Scans stored by Milestone 3
   * before authentication existed have `null`; no user owns them, so they are never shown.
   */
  userId: ObjectId | null;
  url: string;
  hostname: string;
  scanStatus: ScanStatus;
  scanError: ScanError | null;
  /** Separate from scanStatus; null until report generation exists (Milestone 6). */
  reportStatus: ReportStatus | null;
  result: ScanResult | null;
  /**
   * The stored report, set together with `reportStatus: 'completed'`. Optional because scans
   * stored before Milestone 6 don't have the field at all.
   */
  report?: StoredReport | null;
  createdAt: Date;
  startedAt: Date;
  completedAt: Date | null;
}

/** A scan without its (large) result, as returned by `list()`. */
/** A report as stored in MongoDB: like the API's, but with a real Date. */
export type StoredReport = Omit<Report, 'generatedAt'> & { generatedAt: Date };

export type ScanSummaryDocument = Omit<ScanDocument, 'result' | 'report'>;

/** A completed scan: its result and completion time are always there. */
export type CompletedScan = Omit<ScanDocument, 'report' | 'result' | 'completedAt'> & {
  result: ScanResult;
  completedAt: Date;
};

/** Report statuses from which the report job may (still) run. */
const OPEN_REPORT_STATUSES: ReportStatus[] = ['pending', 'generating'];

/** Whose data a call may see or change: always a real user (never null). */
export interface Owner {
  readonly userId: ObjectId;
}

export interface ListOptions {
  /** Page size, 1 to SCAN_LIST_LIMITS.max. */
  limit: number;
  /** Id of the last scan on the previous page; omit for the first page. */
  cursor?: ObjectId;
  /** Only scans for this hostname (compared lowercase, a leading "www." ignored). */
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
  /** The owner's newest completed scans with their results, optionally since `from` or of one `url`. */
  listCompleted(
    owner: Owner,
    options: { limit: number; from?: Date; url?: string },
  ): Promise<CompletedScan[]>;
  /** Whether the owner has a completed scan of exactly this address since `since`. */
  hasCompletedSince(owner: Owner, url: string, since: Date): Promise<boolean>;
  /**
   * SYSTEM TASK, not owner-scoped: marks every scan still `running`, for every user, as
   * failed. Used only by interrupted-scan cleanup. Returns how many changed.
   * `startedBefore` limits it to older scans, for hosts where another process may be scanning.
   */
  failAllRunningScans(error: ScanError, startedBefore?: Date): Promise<number>;

  // --- Report lifecycle (Milestone 6). The worker isn't acting for a user, so these take no
  // owner; the job only ever carries the id of a scan the API created for its owner. ---------

  /** null → pending, only for the owner's completed scan. False if nothing changed. */
  requestReport(owner: Owner, id: ObjectId): Promise<boolean>;
  findForReport(id: ObjectId): Promise<ScanDocument | null>;
  /** pending/generating → generating. False if the report isn't open any more. */
  markReportGenerating(id: ObjectId): Promise<boolean>;
  /** generating → completed, storing the report. False if the scan wasn't generating. */
  saveReport(id: ObjectId, report: StoredReport): Promise<boolean>;
  /** pending/generating → failed. False if the report wasn't open. */
  markReportFailed(id: ObjectId): Promise<boolean>;
  /** Ids of scans whose report is still open (e.g. after a restart), oldest first. */
  findOpenReports(limit: number): Promise<ObjectId[]>;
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
      if (hostname !== undefined) filter.hostname = { $in: hostnameVariants(hostname) };
      if (cursor !== undefined) filter._id = { $lt: cursor };

      // Sort on the unique _id only: every scan has a distinct position, so pages never
      // overlap or skip a scan, even when many scans share the same timestamp. One extra
      // document is fetched to learn whether another page exists.
      const docs = await scans
        .find(filter, { projection: { result: 0, report: 0 } })
        .sort({ _id: -1 })
        .limit(limit + 1)
        .toArray();

      const items: ScanSummaryDocument[] = docs.slice(0, limit);
      const hasMore = docs.length > limit;
      return { items, nextCursor: hasMore ? (items.at(-1)?._id ?? null) : null };
    },

    listCompleted: (owner, { limit, from, url }) =>
      scans
        .find<CompletedScan>(
          {
            ...ownerFilter(owner),
            scanStatus: 'completed',
            ...(from ? { completedAt: { $gte: from } } : {}),
            ...(url === undefined ? {} : { url }),
          },
          { projection: { report: 0 } },
        )
        .sort({ _id: -1 })
        .limit(limit)
        .toArray(),

    async hasCompletedSince(owner, url, since) {
      const found = await scans.findOne(
        { ...ownerFilter(owner), url, scanStatus: 'completed', completedAt: { $gte: since } },
        { projection: { _id: 1 } },
      );
      return found !== null;
    },

    async failAllRunningScans(error, startedBefore) {
      const { modifiedCount } = await scans.updateMany(
        {
          scanStatus: 'running',
          ...(startedBefore ? { startedAt: { $lt: startedBefore } } : {}),
        },
        { $set: { scanStatus: 'failed', scanError: error, result: null, completedAt: now() } },
      );
      return modifiedCount;
    },

    async requestReport(owner, id) {
      const { matchedCount } = await scans.updateOne(
        { ...ownerFilter(owner), _id: id, scanStatus: 'completed', reportStatus: null },
        { $set: { reportStatus: 'pending' } },
      );
      return matchedCount === 1;
    },

    findForReport: (id) => scans.findOne({ _id: id }),

    async markReportGenerating(id) {
      const { matchedCount } = await scans.updateOne(
        { _id: id, scanStatus: 'completed', reportStatus: { $in: OPEN_REPORT_STATUSES } },
        { $set: { reportStatus: 'generating' } },
      );
      return matchedCount === 1;
    },

    async saveReport(id, report) {
      // Only from `generating`: a report that already completed is never overwritten.
      const { matchedCount } = await scans.updateOne(
        { _id: id, reportStatus: 'generating' },
        { $set: { reportStatus: 'completed', report } },
      );
      return matchedCount === 1;
    },

    async markReportFailed(id) {
      const { matchedCount } = await scans.updateOne(
        { _id: id, reportStatus: { $in: OPEN_REPORT_STATUSES } },
        { $set: { reportStatus: 'failed' } },
      );
      return matchedCount === 1;
    },

    async findOpenReports(limit) {
      const docs = await scans
        .find({ reportStatus: { $in: OPEN_REPORT_STATUSES } }, { projection: { _id: 1 } })
        .sort({ _id: 1 })
        .limit(limit)
        .toArray();
      return docs.map((doc) => doc._id);
    },
  };
}

/**
 * The stored hostnames a filter matches: the name with and without one leading "www.", so
 * `example.com` also finds scans of `www.example.com` and the other way round. This is the
 * same "www." rule the scanner uses for internal links (decision 008). Other subdomains are not
 * included: `blog.example.com` is a different site. The (userId, hostname, _id) index still
 * serves the query: MongoDB merges the two sorted index ranges.
 */
export function hostnameVariants(hostname: string): string[] {
  const host = hostname.toLowerCase();
  const bare = host.startsWith('www.') ? host.slice(4) : host;
  return [bare, `www.${bare}`];
}
