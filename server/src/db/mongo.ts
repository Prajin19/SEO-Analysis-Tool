import { MongoClient, type Db, type IndexDescription } from 'mongodb';

/** Name of the collection that stores scans. */
export const SCANS_COLLECTION = 'scans';

/**
 * Indexes on `scans`. Each has an explicit name, and creating them again with the same
 * definition is a no-op, so `ensureScanIndexes()` is safe to run on every startup.
 * - history:            the user's scans, newest first
 * - per-site history:   the user's scans for one hostname, newest first
 * - interrupted scans:  finding scans left in `running`
 * - open reports:       finding reports left `pending`/`generating`, to queue them again
 */
export const SCAN_INDEXES: (IndexDescription & { name: string })[] = [
  { name: 'userId_1__id_-1', key: { userId: 1, _id: -1 } },
  { name: 'userId_1_hostname_1__id_-1', key: { userId: 1, hostname: 1, _id: -1 } },
  { name: 'scanStatus_1_startedAt_1', key: { scanStatus: 1, startedAt: 1 } },
  // Finds reports still pending or generating at startup, so they can be queued again.
  { name: 'reportStatus_1', key: { reportStatus: 1 } },
];

/** Name of the collection that stores user accounts. */
export const USERS_COLLECTION = 'users';

/**
 * Indexes on `users`. The unique email index is what actually guarantees one account per
 * email: even if two registrations for the same address race each other, MongoDB accepts
 * only one. Emails are stored normalized (trimmed, lowercased), so the index compares the
 * normalized form.
 */
export const USER_INDEXES: (IndexDescription & { name: string })[] = [
  { name: 'email_1', key: { email: 1 }, unique: true },
];

/** Name of the collection that stores tracked keywords (and their rank-check leases). */
export const KEYWORDS_COLLECTION = 'keywords';

/**
 * Indexes on `keywords`.
 * - one keyword per user, term, domain and country: the unique index is what prevents
 *   duplicates, even when two create requests race (no check-then-insert).
 * - at most `MAX_KEYWORDS_PER_USER` per user: each keyword takes one numbered `slot` (0, 1
 *   or 2), and the unique `{userId, slot}` index means two racing creates can't both take
 *   the last free slot.
 * - due keywords: the scheduler's "active keywords whose next check is due" query.
 * - leases: reconcile's "leases older than the stale cutoff" query.
 */
export const KEYWORD_INDEXES: (IndexDescription & { name: string })[] = [
  {
    name: 'userId_1_termNormalized_1_targetDomain_1_country_1',
    key: { userId: 1, termNormalized: 1, targetDomain: 1, country: 1 },
    unique: true,
  },
  { name: 'userId_1_slot_1', key: { userId: 1, slot: 1 }, unique: true },
  { name: 'active_1_nextCheckAt_1', key: { active: 1, nextCheckAt: 1 } },
  { name: 'claimedAt_1', key: { claimedAt: 1 } },
];

/** Name of the append-only collection of rank-check results (one row per keyword per slot). */
export const RANKINGS_COLLECTION = 'rankings';

/**
 * Indexes on `rankings` (see docs/decisions.md #004). The names and definitions are the
 * ones `db:setup` has always created, so existing databases are unaffected.
 * - runId_1 (unique): runId = "rank:{keywordId}:{slotStart}" (slotStart as yyyy-mm-ddTHH
 *   UTC), so there is exactly one row per keyword per slot. A retried insert of the same run
 *   fails with E11000 instead of creating a duplicate. keywordId is already inside runId, so
 *   a compound {keywordId, runId} index would add nothing.
 * - keywordId_1_checkedAt_-1: the history query "rankings for keyword X between dates A and
 *   B, newest first".
 */
export const RANKING_INDEXES: (IndexDescription & { name: string })[] = [
  { name: 'runId_1', key: { runId: 1 }, unique: true },
  { name: 'keywordId_1_checkedAt_-1', key: { keywordId: 1, checkedAt: -1 } },
];

/** Name of the collection with each keyword's latest comparison (`_id` is the keyword's id). */
export const COMPARISONS_COLLECTION = 'comparisons';

export interface MongoConnection {
  client: MongoClient;
  db: Db;
  close(): Promise<void>;
}

/**
 * Connects to MongoDB and verifies the connection with a ping, so a wrong URI or an
 * unreachable cluster fails at startup rather than on the first request.
 */
export async function connectMongo(
  uri: string,
  dbName: string,
  options: { serverSelectionTimeoutMS?: number; maxIdleTimeMS?: number } = {},
): Promise<MongoConnection> {
  const client = new MongoClient(uri, {
    serverSelectionTimeoutMS: options.serverSelectionTimeoutMS ?? 10_000,
    ...(options.maxIdleTimeMS ? { maxIdleTimeMS: options.maxIdleTimeMS } : {}),
  });
  try {
    await client.connect();
    const db = client.db(dbName);
    await db.command({ ping: 1 });
    return { client, db, close: () => client.close() };
  } catch (err) {
    await client.close().catch(() => {});
    throw err;
  }
}

/**
 * Creates the scan indexes if they don't exist. Idempotent: MongoDB treats creating an index
 * that already exists with the same definition as a no-op. If an index with the same name
 * but a different definition exists, MongoDB rejects the call; that is surfaced rather than
 * silently dropping and rebuilding an index.
 */
export async function ensureScanIndexes(db: Db): Promise<void> {
  await db.collection(SCANS_COLLECTION).createIndexes(SCAN_INDEXES);
}

/** Creates the user indexes if they don't exist. Idempotent, like `ensureScanIndexes()`. */
export async function ensureUserIndexes(db: Db): Promise<void> {
  await db.collection(USERS_COLLECTION).createIndexes(USER_INDEXES);
}

/**
 * Creates the keyword and ranking indexes if they don't exist. Idempotent, like
 * `ensureScanIndexes()`. The unique ones are what the rank-tracking guarantees rely on.
 */
export async function ensureRankIndexes(db: Db): Promise<void> {
  await db.collection(KEYWORDS_COLLECTION).createIndexes(KEYWORD_INDEXES);
  await db.collection(RANKINGS_COLLECTION).createIndexes(RANKING_INDEXES);
}
