/**
 * Idempotent database setup: `npm run db:setup -w server`.
 *
 * Creates the `rankings` collection and its indexes if they are missing. Re-running it is
 * safe: anything that already exists with the right definition is reported and left alone.
 * If an index exists with a *different* definition, the script stops instead of silently
 * dropping it.
 *
 * Index design (see docs/decisions.md #004):
 *  - runId_1 (unique): runId = "rank:{keywordId}:{slotStart}", where slotStart is the UTC
 *    start of a 6-hour check slot (00, 06, 12 or 18), formatted yyyy-mm-ddTHH,
 *    e.g. "rank:665f1c...:2026-11-27T06". That allows up to 4 rows per keyword per day and
 *    exactly one per slot. The keywordId is already inside runId, so one runId can never
 *    span multiple keywords, and a compound {keywordId, runId} index would add nothing.
 *    The unique index makes a retried insert fail with E11000, so a crashed-and-retried
 *    rank check cannot create a duplicate row.
 *    The runId is generated once, when the job is enqueued, stored in the BullMQ job data,
 *    and reused by every retry (implemented in Milestone 9). The BullMQ jobId is a separate
 *    colon-free id, "rank-{keywordId}-{slotStart}", because BullMQ custom job ids must not
 *    contain ":".
 *  - keywordId_1_checkedAt_-1: serves the history-chart query
 *    "rankings for keyword X between dates A and B, newest first".
 */
import { MongoClient, type Db, type IndexDescription } from 'mongodb';
import { EnvValidationError, loadEnv } from '../src/config/env.js';
import { describeError } from '../src/lib/redact.js';

type IndexSpec = IndexDescription & { name: string };

const RANKINGS_INDEXES: IndexSpec[] = [
  { name: 'runId_1', key: { runId: 1 }, unique: true },
  { name: 'keywordId_1_checkedAt_-1', key: { keywordId: 1, checkedAt: -1 } },
];

async function ensureCollection(db: Db, name: string): Promise<void> {
  const existing = await db.listCollections({ name }, { nameOnly: true }).toArray();
  if (existing.length > 0) {
    console.log(`collection "${name}": already exists`);
    return;
  }
  await db.createCollection(name);
  console.log(`collection "${name}": created`);
}

async function ensureIndexes(db: Db, collectionName: string, specs: IndexSpec[]): Promise<void> {
  const collection = db.collection(collectionName);
  const existing = await collection.indexes();

  for (const spec of specs) {
    const current = existing.find((index) => index.name === spec.name);
    if (!current) {
      await collection.createIndex(spec.key, { name: spec.name, unique: spec.unique ?? false });
      console.log(`index "${collectionName}.${spec.name}": created`);
      continue;
    }

    const sameKey = JSON.stringify(current.key) === JSON.stringify(spec.key);
    const sameUnique = (current.unique ?? false) === (spec.unique ?? false);
    if (!sameKey || !sameUnique) {
      throw new Error(
        `index "${collectionName}.${spec.name}" exists with a different definition ` +
          `(key=${JSON.stringify(current.key)}, unique=${current.unique ?? false}). ` +
          'Resolve this manually; the script will not drop indexes.',
      );
    }
    console.log(`index "${collectionName}.${spec.name}": already exists`);
  }
}

async function printIndexes(db: Db, collectionName: string): Promise<void> {
  const indexes = await db.collection(collectionName).indexes();
  console.log(`\nindexes on "${collectionName}":`);
  for (const index of indexes) {
    console.log(
      `  ${index.name}  key=${JSON.stringify(index.key)}${index.unique ? '  (unique)' : ''}`,
    );
  }
}

async function main(): Promise<void> {
  const env = loadEnv();
  const client = new MongoClient(env.MONGODB_URI, { serverSelectionTimeoutMS: 10_000 });

  try {
    await client.connect();
    const db = client.db(env.MONGODB_DB_NAME);
    console.log(`connected to database "${env.MONGODB_DB_NAME}"`);

    await ensureCollection(db, 'rankings');
    await ensureIndexes(db, 'rankings', RANKINGS_INDEXES);
    await printIndexes(db, 'rankings');
  } finally {
    await client.close();
  }
}

main().catch((err: unknown) => {
  if (err instanceof EnvValidationError) {
    console.error(err.message);
  } else {
    console.error(`db:setup failed: ${describeError(err)}`);
  }
  process.exit(1);
});
