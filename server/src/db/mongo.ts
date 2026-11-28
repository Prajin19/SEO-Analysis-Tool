import { MongoClient, type Db, type IndexDescription } from 'mongodb';

/** Name of the collection that stores scans. */
export const SCANS_COLLECTION = 'scans';

/**
 * Indexes on `scans`. Each has an explicit name, and creating them again with the same
 * definition is a no-op, so `ensureScanIndexes()` is safe to run on every startup.
 * - history:            the user's scans, newest first
 * - per-site history:   the user's scans for one hostname, newest first
 * - interrupted scans:  finding scans left in `running`
 */
export const SCAN_INDEXES: (IndexDescription & { name: string })[] = [
  { name: 'userId_1__id_-1', key: { userId: 1, _id: -1 } },
  { name: 'userId_1_hostname_1__id_-1', key: { userId: 1, hostname: 1, _id: -1 } },
  { name: 'scanStatus_1_startedAt_1', key: { scanStatus: 1, startedAt: 1 } },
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
  options: { serverSelectionTimeoutMS?: number } = {},
): Promise<MongoConnection> {
  const client = new MongoClient(uri, {
    serverSelectionTimeoutMS: options.serverSelectionTimeoutMS ?? 10_000,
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
