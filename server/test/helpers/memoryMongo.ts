import { randomUUID } from 'node:crypto';
import { MongoMemoryReplSet, MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient, type Db } from 'mongodb';

/**
 * A throwaway MongoDB for tests, running locally in a child process.
 *
 * Tests must NEVER touch Atlas. This helper never reads `MONGODB_URI` or `server/.env`; it
 * only uses the URI of the local in-memory server, and `assertLocalUri` refuses anything
 * that isn't a loopback `mongodb://` address, so a mistake fails loudly instead of writing
 * to the real database.
 *
 * The first run downloads a MongoDB binary (cached afterwards, so tests are offline from
 * then on). That's why startup gets a long timeout.
 */
export const MEMORY_MONGO_STARTUP_TIMEOUT_MS = 180_000;

export interface MemoryMongo {
  uri: string;
  client: MongoClient;
  /** A fresh, uniquely named database for one test file. */
  db: Db;
  stop(): Promise<void>;
}

export function assertLocalUri(uri: string): void {
  if (!/^mongodb:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\/?/.test(uri)) {
    throw new Error('Refusing to run tests against a non-local MongoDB URI');
  }
}

export async function startMemoryMongo(): Promise<MemoryMongo> {
  const server = await MongoMemoryServer.create({ instance: { ip: '127.0.0.1' } });
  const uri = server.getUri();
  assertLocalUri(uri);

  const client = await MongoClient.connect(uri);
  const db = client.db(`test_${randomUUID().replaceAll('-', '')}`);
  return {
    uri,
    client,
    db,
    async stop() {
      await client.close();
      await server.stop();
    },
  };
}

/**
 * Like `startMemoryMongo`, but a one-member replica set, because MongoDB transactions
 * (used to commit rank runs) need one. Atlas clusters are replica sets too.
 */
export async function startMemoryReplSet(): Promise<MemoryMongo> {
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger', ip: '127.0.0.1' },
  });
  const uri = replSet.getUri();
  assertLocalUri(uri);

  const client = await MongoClient.connect(uri);
  const db = client.db(`test_${randomUUID().replaceAll('-', '')}`);
  return {
    uri,
    client,
    db,
    async stop() {
      await client.close();
      await replSet.stop();
    },
  };
}
