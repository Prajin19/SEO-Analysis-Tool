/**
 * Idempotent database setup: `npm run db:setup -w server`.
 *
 * Creates the `rankings` and `keywords` collections and their indexes if they are missing.
 * Re-running it is safe: anything that already exists with the right definition is reported
 * and left alone. If an index exists with a *different* definition, the script stops instead
 * of silently dropping it.
 *
 * The index definitions, and why each exists, live in `src/db/mongo.ts` (RANKING_INDEXES,
 * KEYWORD_INDEXES), shared with server startup so the two can never disagree. The runId
 * format and the rank-check rules are in CLAUDE.md and docs/decisions.md #004.
 */
import { MongoClient, type Db, type IndexDescription } from 'mongodb';
import {
  KEYWORD_INDEXES,
  KEYWORDS_COLLECTION,
  RANKING_INDEXES,
  RANKINGS_COLLECTION,
} from '../src/db/mongo.js';
import { EnvValidationError, loadEnv } from '../src/config/env.js';
import { describeError } from '../src/lib/redact.js';

type IndexSpec = IndexDescription & { name: string };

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

    for (const [name, specs] of [
      [RANKINGS_COLLECTION, RANKING_INDEXES],
      [KEYWORDS_COLLECTION, KEYWORD_INDEXES],
    ] as const) {
      await ensureCollection(db, name);
      await ensureIndexes(db, name, specs);
      await printIndexes(db, name);
    }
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
