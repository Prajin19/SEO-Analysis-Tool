import { ApiErrorSchema, HealthResponseSchema } from '@seo/shared';
import { MongoClient } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { SafeHttpClient } from '../../src/net/safeHttp.js';
import { TEST_ORIGIN, TEST_SESSION } from '../helpers/auth.js';
import {
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryMongo,
  type MemoryMongo,
} from '../helpers/memoryMongo.js';

const unusedHttp = {
  request: () => Promise.reject(new Error('not used')),
  close: () => Promise.resolve(),
  destroy: () => Promise.resolve(),
} as SafeHttpClient;

describe('GET /api/health', () => {
  let mongo: MemoryMongo;

  beforeAll(async () => {
    mongo = await startMemoryMongo();
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

  afterAll(() => mongo?.stop());

  it('returns 200 when the database answers', async () => {
    const res = await request(
      createApp({
        enqueueRankCheck: null, // rank tracking is not part of these tests
        db: mongo.db,
        http: unusedHttp,
        session: TEST_SESSION,
        allowedOrigins: [TEST_ORIGIN],
      }),
    ).get('/api/health');
    expect(res.status).toBe(200);
    expect(HealthResponseSchema.parse(res.body)).toEqual({ status: 'ok', db: 'up' });
  });

  it('returns 503 in the shared error shape when the database is unreachable', async () => {
    // Nothing listens on port 1, and a short timeout keeps the test fast.
    const unreachable = new MongoClient('mongodb://127.0.0.1:1/', {
      serverSelectionTimeoutMS: 300,
    });
    const app = createApp({
      enqueueRankCheck: null, // rank tracking is not part of these tests
      db: unreachable.db('nowhere'),
      http: unusedHttp,
      session: TEST_SESSION,
      allowedOrigins: [TEST_ORIGIN],
    });

    const res = await request(app).get('/api/health');
    expect(res.status).toBe(503);
    expect(ApiErrorSchema.parse(res.body)).toEqual({
      error: { code: 'DB_UNAVAILABLE', message: 'The database is not reachable' },
    });
    await unreachable.close();
  });
});
