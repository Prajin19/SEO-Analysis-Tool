import { RANKING_HISTORY_MAX } from '@seo/shared';
import { MongoServerError, ObjectId, type ClientSession, type Db, type Filter } from 'mongodb';
import { RANKINGS_COLLECTION } from '../db/mongo.js';
import { AppError } from '../lib/errors.js';
import type { Owner } from './scanRepository.js';

/**
 * The only code that reads or writes the `rankings` collection (the "models" layer).
 *
 * The collection is **append-only**: one snapshot per keyword per slot, never updated or
 * deleted by the app. The unique `runId` index guarantees "one row per slot": a second
 * insert of the same run fails with RUN_ALREADY_STORED.
 *
 * The unique index alone does **not** decide *who* may store a run: inserting first must
 * not let a stale or superseded attempt win. Snapshots are therefore written only by
 * `rankRunCommit.ts`, inside a transaction that also completes the run under the current
 * lease, so a snapshot is stored if and only if the lease holder completed the run.
 */

/** A search result's address and its place in the results. */
export interface RankedPage {
  position: number;
  url: string;
}

/** One rank-check result, as stored in MongoDB. */
export interface RankingSnapshotDocument {
  _id: ObjectId;
  /** `rank:{keywordId}:{yyyy-mm-ddTHH}`. Unique. */
  runId: string;
  keywordId: ObjectId;
  /** The keyword's owner, so history reads can be owner-scoped without a join. */
  userId: ObjectId;
  slotStart: Date;
  checkedAt: Date;
  /** Position in the top results, or null when the domain wasn't found there. */
  position: number | null;
  /** The ranking URL, or null when not found. */
  url: string | null;
  /** The results above `url`, or all of them when not found. Missing in older snapshots. */
  pagesAbove?: RankedPage[];
  createdAt: Date;
}

export type NewSnapshot = Required<Omit<RankingSnapshotDocument, '_id' | 'createdAt'>>;
/** A row of the history, which doesn't need the pages above. */
export type HistoryRow = Omit<RankingSnapshotDocument, 'pagesAbove'>;

export interface ListSnapshotsOptions {
  /** Inclusive lower bound on checkedAt. */
  from?: Date;
  /** Inclusive upper bound on checkedAt. */
  to?: Date;
  /** 1 to RANKING_LIST_MAX (default RANKING_LIST_MAX). */
  limit?: number;
}

export interface RankingRepository {
  /**
   * Stores a snapshot. Use it only inside the run-commit transaction (pass its `session`).
   * @throws AppError RUN_ALREADY_STORED if this run is already stored
   */
  insertSnapshot(
    snapshot: NewSnapshot,
    options?: { session?: ClientSession },
  ): Promise<RankingSnapshotDocument>;
  findByRunId(runId: string): Promise<RankingSnapshotDocument | null>;
  /** The owner's newest snapshot for a keyword, with the pages above. */
  findLatest(owner: Owner, keywordId: ObjectId): Promise<RankingSnapshotDocument | null>;
  /** The owner's snapshots for one keyword, newest first. Empty for someone else's keyword. */
  listForKeyword(
    owner: Owner,
    keywordId: ObjectId,
    options?: ListSnapshotsOptions,
  ): Promise<HistoryRow[]>;
  /** Only the positions of several of the owner's keywords, checked at or after `from`. */
  listPositions(owner: Owner, keywordIds: ObjectId[], from: Date): Promise<PositionRow[]>;
}

export type PositionRow = Pick<RankingSnapshotDocument, 'keywordId' | 'checkedAt' | 'position'>;

/** Most snapshots returned by one history read (90 days at 4 checks a day is 360). */
export const RANKING_LIST_MAX = RANKING_HISTORY_MAX;

/** MongoDB's error code for a unique-index violation. */
const DUPLICATE_KEY = 11000;

/** @param now Clock used for timestamps; injectable so tests are deterministic. */
export function createRankingRepository(
  db: Db,
  { now = () => new Date() }: { now?: () => Date } = {},
): RankingRepository {
  const rankings = db.collection<RankingSnapshotDocument>(RANKINGS_COLLECTION);

  return {
    async insertSnapshot(snapshot, { session } = {}) {
      const doc: RankingSnapshotDocument = { _id: new ObjectId(), ...snapshot, createdAt: now() };
      try {
        await rankings.insertOne(doc, { session });
        return doc;
      } catch (err) {
        // Relies on the unique index rather than a check-then-insert, which could race.
        if (err instanceof MongoServerError && err.code === DUPLICATE_KEY) {
          throw new AppError('RUN_ALREADY_STORED', 'This rank run is already stored', undefined, {
            cause: err,
          });
        }
        throw err;
      }
    },

    findByRunId: (runId) => rankings.findOne({ runId }),

    findLatest: (owner, keywordId) =>
      rankings.findOne({ userId: owner.userId, keywordId }, { sort: { checkedAt: -1, _id: -1 } }),

    listForKeyword(owner, keywordId, { from, to, limit = RANKING_LIST_MAX } = {}) {
      if (!Number.isInteger(limit) || limit < 1 || limit > RANKING_LIST_MAX) {
        throw new RangeError(`limit must be an integer from 1 to ${RANKING_LIST_MAX}`);
      }
      const filter: Filter<RankingSnapshotDocument> = { userId: owner.userId, keywordId };
      if (from || to) {
        filter.checkedAt = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
      }
      return rankings
        .find<HistoryRow>(filter, { projection: { pagesAbove: 0 } })
        .sort({ checkedAt: -1, _id: -1 })
        .limit(limit)
        .toArray();
    },

    listPositions: (owner, keywordIds, from) =>
      rankings
        .find<PositionRow>(
          { userId: owner.userId, keywordId: { $in: keywordIds }, checkedAt: { $gte: from } },
          { projection: { _id: 0, keywordId: 1, checkedAt: 1, position: 1 } },
        )
        .toArray(),
  };
}
