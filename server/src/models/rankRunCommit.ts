import type { MongoClient, ObjectId } from 'mongodb';
import { AppError } from '../lib/errors.js';
import type { KeywordRepository, Lease } from './keywordRepository.js';
import type { RankedPage, RankingRepository } from './rankingRepository.js';

/**
 * Commits a finished rank run: stores its snapshot **and** completes the keyword's run (the
 * fenced lease update) in **one MongoDB transaction**.
 *
 * Why a transaction: the unique `runId` index stops duplicate rows, but it can't tell a
 * current lease holder from a stale or superseded one. If the snapshot were inserted on
 * its own, an old attempt that reached the insert first would "win", and a crash between
 * the insert and the lease update would leave a stored run whose keyword was never
 * completed. Inside one transaction:
 *
 * 1. The fenced `completeRun` runs first. It matches only the current holder whose lease
 *    is live at the time of **this attempt** (the clock is read inside the transaction
 *    callback, so a retried attempt can't reuse an earlier, still-fresh timestamp). If it
 *    matches nothing, the transaction is aborted: **nothing** is written.
 * 2. The snapshot is inserted. If that fails (for example, the run is somehow already
 *    stored), the transaction is aborted and the keyword update is rolled back too.
 *
 * So a snapshot exists if and only if the current lease holder completed the run, and
 * there's no in-between state for a crash to leave behind. If another worker takes the
 * lease while the transaction runs, MongoDB reports a write conflict, the driver retries
 * the transaction, and the fenced update then matches nothing.
 *
 * Alternative considered: an "outbox" (write the result into the keyword document under
 * the fence, then copy it into `rankings`). It needs no replica set, but every run then
 * has to repair a possibly-missing copy first. MongoDB Atlas (including the free tier) is a
 * replica set, so transactions are available and simpler to reason about.
 */

export type CommitOutcome = 'committed' | 'lease_lost' | 'already_stored';

export interface CommitRunInput {
  /** The keyword's owner (copied onto the snapshot for owner-scoped history reads). */
  userId: ObjectId;
  slotStart: Date;
  intervalHours: number;
  /**
   * When the ranking was checked: stored on the snapshot and the keyword. It is **not** used
   * to validate the lease; the committer reads its own clock for that on every attempt.
   */
  checkedAt: Date;
  position: number | null;
  url: string | null;
  pagesAbove: RankedPage[];
}

export interface RankRunCommitter {
  commitRun(lease: Lease, input: CommitRunInput): Promise<CommitOutcome>;
}

/** Thrown inside the transaction callback to abort it when the lease is not ours. */
class LeaseLost extends Error {}

/**
 * @param now Clock for lease validation; injectable so tests can move time between
 *   transaction attempts.
 */
export function createRankRunCommitter({
  client,
  keywords,
  rankings,
  now = () => new Date(),
}: {
  client: MongoClient;
  keywords: KeywordRepository;
  rankings: RankingRepository;
  now?: () => Date;
}): RankRunCommitter {
  return {
    async commitRun(
      lease,
      { userId, slotStart, intervalHours, checkedAt, position, url, pagesAbove },
    ) {
      try {
        await client.withSession((session) =>
          session.withTransaction(
            // The driver may run this callback more than once (it retries transient errors
            // such as write conflicts). Everything time-dependent is therefore read inside it:
            // the lease must be live *at this attempt*, not when the commit began.
            async () => {
              const completed = await keywords.completeRun(
                lease,
                { slotStart, intervalHours, checkedAt, position, now: now() },
                { session },
              );
              if (!completed) throw new LeaseLost();
              await rankings.insertSnapshot(
                {
                  runId: lease.runId,
                  keywordId: lease.keywordId,
                  userId,
                  slotStart,
                  checkedAt,
                  position,
                  url,
                  pagesAbove,
                },
                { session },
              );
            },
            { writeConcern: { w: 'majority' } },
          ),
        );
        return 'committed';
      } catch (err) {
        if (err instanceof LeaseLost) return 'lease_lost';
        if (err instanceof AppError && err.code === 'RUN_ALREADY_STORED') return 'already_stored';
        throw err;
      }
    },
  };
}
