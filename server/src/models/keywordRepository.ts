import { randomUUID } from 'node:crypto';
import { MAX_KEYWORDS_PER_USER } from '@seo/shared';
import { MongoServerError, ObjectId, type ClientSession, type Db, type Filter } from 'mongodb';
import { KEYWORDS_COLLECTION } from '../db/mongo.js';
import { AppError } from '../lib/errors.js';
import { nextSlotBoundary } from '../rank/slots.js';
import type { Owner } from './scanRepository.js';

/**
 * The only code that reads or writes the `keywords` collection (the "models" layer).
 *
 * A keyword is a search term a user tracks for one domain in one country. Its document also
 * holds the **rank-check lease**: which run is working on it right now. The lease is how
 * several workers (or a retry and a stalled original) agree that only one of them checks a
 * keyword at a time. The rules, from CLAUDE.md and plan decision D9:
 *
 * - **Acquire** with one atomic `findOneAndUpdate`, never a read followed by a write. It
 *   succeeds only if the keyword is due (or this is the same run) **and** the lease is free,
 *   already held by the same run, or stale. Every acquire gets a new random `claimToken`.
 * - **Stale** means `claimedAt < now − 15 min`. At exactly 15 minutes it is still active.
 * - **Renew, complete and release** filter on `{ _id, claimRunId, claimToken }`. The token is
 *   the fencing token: once anyone else (including a retry of the same run) has acquired the
 *   lease, an older holder's calls match nothing and change nothing.
 * - **Reconcile** clears a stale lease only with an exact compare-and-clear on what it read
 *   (`claimRunId`, `claimToken` and `claimedAt`), so a lease renewed in between survives.
 *
 * Ownership: user-facing methods take an `owner`, like the scan repository. The lease and
 * scheduler methods are system tasks used by the rank worker and are not owner-scoped.
 */

/**
 * At most this many keywords per user (plan decision D6): protects the Serper credits. Defined
 * in `@seo/shared` so the web client enforces the same limit; re-exported here for callers.
 */
export { MAX_KEYWORDS_PER_USER };

/** A lease older than this is stale and may be taken over or cleared. */
export const LEASE_STALE_AFTER_MS = 15 * 60 * 1000;

/** A keyword as stored in MongoDB. */
export interface KeywordDocument {
  _id: ObjectId;
  userId: ObjectId;
  /** As the user typed it (trimmed). */
  term: string;
  /** Trimmed, lowercased, inner whitespace collapsed: what duplicates are compared on. */
  termNormalized: string;
  /** Lowercase hostname. */
  targetDomain: string;
  /** Lowercase ISO 3166-1 alpha-2 code, e.g. `us`. */
  country: string;
  /** 0 to MAX_KEYWORDS_PER_USER − 1; unique per user, which enforces the cap atomically. */
  slot: number;
  active: boolean;
  /** The page scanned once a day, or null. Keywords stored before this existed lack the field. */
  pageUrl?: string | null;
  createdAt: Date;
  /** The keyword is due when `nextCheckAt <= now`. Always a slot boundary after a check. */
  nextCheckAt: Date;
  lastCheckedAt: Date | null;
  /** Position in the top results, or null when not found (or never checked). */
  lastPosition: number | null;
  lastRunId: string | null;
  /** The run holding the lease, or null when free. */
  claimRunId: string | null;
  /** Random per acquisition (fencing token), or null when free. */
  claimToken: string | null;
  /** Set on acquire and on every renewal, or null when free. */
  claimedAt: Date | null;
}

export interface NewKeyword {
  term: string;
  targetDomain: string;
  country: string;
}

/** What a lease holder must present to renew, complete or release. */
export interface Lease {
  keywordId: ObjectId;
  runId: string;
  token: string;
}

export interface AcquiredLease extends Lease {
  /** The keyword as it was right after acquiring (term, domain, country, owner...). */
  keyword: KeywordDocument;
}

export interface CompleteRunInput {
  /** The run's slot start. The next check is due at the next slot boundary after it. */
  slotStart: Date;
  intervalHours: number;
  /** When the ranking was checked (recorded as `lastCheckedAt`). Not used for the lease. */
  checkedAt: Date;
  position: number | null;
  /**
   * The current time, read just before this write: the lease must still be live then
   * (`claimedAt >= now − 15 min`). Inside a transaction, read it again on every attempt.
   */
  now: Date;
}

/** A lease as read by reconcile, used for the compare-and-clear. */
export interface ObservedLease {
  keywordId: ObjectId;
  claimRunId: string | null;
  claimToken: string | null;
  claimedAt: Date;
}

/** A page to scan daily, and whose it is. */
export interface LinkedPage {
  owner: Owner;
  url: string;
}

export interface KeywordRepository {
  /**
   * @throws AppError KEYWORD_EXISTS for the same term, domain and country (case-insensitive)
   * @throws AppError KEYWORD_LIMIT when the owner already has MAX_KEYWORDS_PER_USER
   */
  create(owner: Owner, keyword: NewKeyword): Promise<KeywordDocument>;
  listByOwner(owner: Owner): Promise<KeywordDocument[]>;
  findByOwner(owner: Owner, id: ObjectId): Promise<KeywordDocument | null>;
  /** Returns false if no keyword with this id belongs to the owner. */
  deleteByOwner(owner: Owner, id: ObjectId): Promise<boolean>;
  /** Links a page (null unlinks). Returns the updated keyword, or null if it isn't the owner's. */
  setPage(owner: Owner, id: ObjectId, pageUrl: string | null): Promise<KeywordDocument | null>;
  /** Whether any of the owner's active keywords is linked to exactly this page. */
  isPageLinked(owner: Owner, pageUrl: string): Promise<boolean>;

  // --- System tasks (rank worker and scheduler), not owner-scoped ---------------------------

  /** Every page linked to an active keyword, once per user however many keywords share it. */
  listLinkedPages(): Promise<LinkedPage[]>;
  /** Active keywords due for a check, the most overdue first. */
  findDue(now: Date, limit?: number): Promise<KeywordDocument[]>;
  /** Takes the lease for `runId`, or returns null (not due, or someone else holds it). */
  acquireLease(keywordId: ObjectId, runId: string, now: Date): Promise<AcquiredLease | null>;
  /** Sets `claimedAt = now`. False means the lease was lost: stop without side effects. */
  renewLease(lease: Lease, now: Date): Promise<boolean>;
  /**
   * Records the result, schedules the next check and frees the lease. Matches only the
   * current holder with a live lease at `result.now` (`claimedAt >= now − 15 min`). False:
   * lease lost or stale. Pass `session` to run it inside a transaction (see rankRunCommit.ts).
   */
  completeRun(
    lease: Lease,
    result: CompleteRunInput,
    options?: { session?: ClientSession },
  ): Promise<boolean>;
  /** Frees the lease without recording anything. False: it was no longer ours. */
  releaseLease(lease: Lease): Promise<boolean>;
  /** Leases whose `claimedAt` is older than the stale cutoff for `now`. */
  findStaleLeases(now: Date): Promise<ObservedLease[]>;
  /** Clears one stale lease, only if it is exactly as observed and still stale. */
  clearStaleLease(observed: ObservedLease, now: Date): Promise<boolean>;
  /** findStaleLeases + clearStaleLease for each. Returns how many were cleared. */
  clearStaleLeases(now: Date): Promise<number>;
}

/** MongoDB's error code for a unique-index violation. */
const DUPLICATE_KEY = 11000;

/** The same normalization the API schema applies, repeated here as a safety net. */
export function normalizeTerm(term: string): string {
  return term.trim().replace(/\s+/g, ' ').toLowerCase();
}

function staleCutoff(now: Date): Date {
  return new Date(now.getTime() - LEASE_STALE_AFTER_MS);
}

/** The fields that make up a lease, all null when the keyword is free. */
const FREE_LEASE = { claimRunId: null, claimToken: null, claimedAt: null } as const;

/** Matches only the current holder of this exact lease. */
function leaseFilter(lease: Lease): Filter<KeywordDocument> {
  return { _id: lease.keywordId, claimRunId: lease.runId, claimToken: lease.token };
}

/** Which unique index a duplicate-key error came from (MongoDB reports its key pattern). */
function duplicateIndex(err: unknown): 'slot' | 'keyword' | null {
  if (!(err instanceof MongoServerError) || err.code !== DUPLICATE_KEY) return null;
  const pattern: unknown = err.keyPattern;
  return typeof pattern === 'object' && pattern !== null && 'slot' in pattern ? 'slot' : 'keyword';
}

/** @param now Clock used for timestamps; injectable so tests are deterministic. */
export function createKeywordRepository(
  db: Db,
  { now = () => new Date() }: { now?: () => Date } = {},
): KeywordRepository {
  const keywords = db.collection<KeywordDocument>(KEYWORDS_COLLECTION);

  const repo: KeywordRepository = {
    async create(owner, { term, targetDomain, country }) {
      const timestamp = now();
      const base = {
        userId: owner.userId,
        term: term.trim(),
        termNormalized: normalizeTerm(term),
        targetDomain: targetDomain.trim().toLowerCase(),
        country: country.trim().toLowerCase(),
        active: true,
        pageUrl: null,
        createdAt: timestamp,
        // Due at once: a new keyword is checked in the current slot (plan decision D6).
        nextCheckAt: timestamp,
        lastCheckedAt: null,
        lastPosition: null,
        lastRunId: null,
        ...FREE_LEASE,
      };

      // Take a free slot. The unique {userId, slot} index decides races: if another create
      // took the same slot first, read the slots again and try the next free one.
      for (let attempt = 0; attempt < MAX_KEYWORDS_PER_USER; attempt++) {
        const used = await keywords.distinct('slot', { userId: owner.userId });
        const slot = [...Array(MAX_KEYWORDS_PER_USER).keys()].find((s) => !used.includes(s));
        if (slot === undefined) break;

        const doc: KeywordDocument = { _id: new ObjectId(), ...base, slot };
        try {
          await keywords.insertOne(doc);
          return doc;
        } catch (err) {
          const index = duplicateIndex(err);
          if (index === 'keyword') {
            throw new AppError('KEYWORD_EXISTS', 'You are already tracking this keyword');
          }
          if (index !== 'slot') throw err;
          // Lost the race for this slot: try again.
        }
      }
      throw new AppError(
        'KEYWORD_LIMIT',
        `You can track at most ${MAX_KEYWORDS_PER_USER} keywords`,
        { limit: MAX_KEYWORDS_PER_USER },
      );
    },

    listByOwner: (owner) =>
      keywords.find({ userId: owner.userId }).sort({ createdAt: 1, _id: 1 }).toArray(),

    findByOwner: (owner, id) => keywords.findOne({ userId: owner.userId, _id: id }),

    async deleteByOwner(owner, id) {
      const { deletedCount } = await keywords.deleteOne({ userId: owner.userId, _id: id });
      return deletedCount === 1;
    },

    setPage: (owner, id, pageUrl) =>
      keywords.findOneAndUpdate(
        { userId: owner.userId, _id: id },
        { $set: { pageUrl } },
        { returnDocument: 'after' },
      ),

    async isPageLinked(owner, pageUrl) {
      const found = await keywords.findOne(
        { userId: owner.userId, active: true, pageUrl },
        { projection: { _id: 1 } },
      );
      return found !== null;
    },

    async listLinkedPages() {
      const pages = await keywords
        .aggregate<{ _id: { userId: ObjectId; url: string } }>([
          { $match: { active: true, pageUrl: { $type: 'string' } } },
          { $group: { _id: { userId: '$userId', url: '$pageUrl' } } },
          { $sort: { _id: 1 } },
        ])
        .toArray();
      return pages.map(({ _id: { userId, url } }) => ({ owner: { userId }, url }));
    },

    findDue: (at, limit = 100) =>
      keywords
        .find({ active: true, nextCheckAt: { $lte: at } })
        .sort({ nextCheckAt: 1, _id: 1 })
        .limit(limit)
        .toArray(),

    async acquireLease(keywordId, runId, at) {
      const token = randomUUID();
      const keyword = await keywords.findOneAndUpdate(
        {
          _id: keywordId,
          active: true,
          $and: [
            // Due, or a retry of the run that already holds it (the retry still gets a new
            // token, which fences out the earlier attempt).
            { $or: [{ nextCheckAt: { $lte: at } }, { claimRunId: runId }] },
            // Free, held by this same run, or stale.
            {
              $or: [
                { claimRunId: null },
                { claimRunId: runId },
                { claimedAt: { $lt: staleCutoff(at) } },
              ],
            },
          ],
        },
        { $set: { claimRunId: runId, claimToken: token, claimedAt: at } },
        { returnDocument: 'after' },
      );
      return keyword ? { keywordId, runId, token, keyword } : null;
    },

    async renewLease(lease, at) {
      const { matchedCount } = await keywords.updateOne(leaseFilter(lease), {
        $set: { claimedAt: at },
      });
      return matchedCount === 1;
    },

    async completeRun(
      lease,
      { slotStart, intervalHours, checkedAt, position, now: at },
      { session } = {},
    ) {
      const { matchedCount } = await keywords.updateOne(
        // Only the current holder, and only while the lease is still live: a holder whose
        // lease went stale must renew (proving nobody took over) before it may complete.
        { ...leaseFilter(lease), claimedAt: { $gte: staleCutoff(at) } },
        {
          $set: {
            lastCheckedAt: checkedAt,
            lastPosition: position,
            lastRunId: lease.runId,
            // The next slot boundary, never checkedAt + interval, so late checks don't drift.
            nextCheckAt: nextSlotBoundary(slotStart, intervalHours),
            ...FREE_LEASE,
          },
        },
        { session },
      );
      return matchedCount === 1;
    },

    async releaseLease(lease) {
      const { matchedCount } = await keywords.updateOne(leaseFilter(lease), {
        $set: FREE_LEASE,
      });
      return matchedCount === 1;
    },

    async findStaleLeases(at) {
      const docs = await keywords
        .find(
          { claimedAt: { $lt: staleCutoff(at) } },
          { projection: { _id: 1, claimRunId: 1, claimToken: 1, claimedAt: 1 } },
        )
        .toArray();
      return docs.map((doc) => ({
        keywordId: doc._id,
        claimRunId: doc.claimRunId,
        claimToken: doc.claimToken,
        claimedAt: doc.claimedAt as Date, // non-null: the filter matched on it
      }));
    },

    async clearStaleLease(observed, at) {
      const { matchedCount } = await keywords.updateOne(
        {
          _id: observed.keywordId,
          claimRunId: observed.claimRunId,
          claimToken: observed.claimToken,
          claimedAt: { $eq: observed.claimedAt, $lt: staleCutoff(at) },
        },
        { $set: FREE_LEASE },
      );
      return matchedCount === 1;
    },

    async clearStaleLeases(at) {
      let cleared = 0;
      for (const observed of await repo.findStaleLeases(at)) {
        if (await repo.clearStaleLease(observed, at)) cleared++;
      }
      return cleared;
    },
  };
  return repo;
}
