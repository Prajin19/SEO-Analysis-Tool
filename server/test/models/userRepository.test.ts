import { ObjectId } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureUserIndexes, USER_INDEXES, USERS_COLLECTION } from '../../src/db/mongo.js';
import { createUserRepository, type UserRepository } from '../../src/models/userRepository.js';
import {
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryMongo,
  type MemoryMongo,
} from '../helpers/memoryMongo.js';

const FIXED_TIME = new Date('2026-11-28T10:00:00.000Z');
const HASH = '$2b$04$abcdefghijklmnopqrstuuJ5t1ZcV6pVYnZbZ0t9yJm4n0OqA1tOe'; // a stand-in hash

describe('userRepository (in-memory MongoDB)', () => {
  let mongo: MemoryMongo;
  let repo: UserRepository;

  beforeAll(async () => {
    mongo = await startMemoryMongo();
    await ensureUserIndexes(mongo.db);
    repo = createUserRepository(mongo.db, { now: () => FIXED_TIME });
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

  afterAll(() => mongo?.stop());

  beforeEach(async () => {
    await mongo.db.collection(USERS_COLLECTION).deleteMany({});
  });

  describe('ensureUserIndexes', () => {
    it('creates the unique email index, and running it again changes nothing', async () => {
      const first = await mongo.db.collection(USERS_COLLECTION).indexes();
      await ensureUserIndexes(mongo.db);
      const second = await mongo.db.collection(USERS_COLLECTION).indexes();
      expect(second).toEqual(first);
      expect(second.find((i) => i.name === USER_INDEXES[0]?.name)).toMatchObject({
        key: { email: 1 },
        unique: true,
      });
    });
  });

  describe('insertUser', () => {
    it('stores exactly the normalized email, the hash and a timestamp', async () => {
      const user = await repo.insertUser({ email: '  Ann@Example.COM ', passwordHash: HASH });
      expect(await mongo.db.collection(USERS_COLLECTION).findOne({ _id: user._id })).toEqual({
        _id: user._id,
        email: 'ann@example.com',
        passwordHash: HASH,
        createdAt: FIXED_TIME,
      });
    });

    it('rejects a duplicate email with EMAIL_TAKEN, ignoring case and spaces', async () => {
      await repo.insertUser({ email: 'ann@example.com', passwordHash: HASH });
      await expect(
        repo.insertUser({ email: ' ANN@example.com', passwordHash: HASH }),
      ).rejects.toMatchObject({
        code: 'EMAIL_TAKEN',
        message: 'An account with this email already exists',
      });
      expect(await mongo.db.collection(USERS_COLLECTION).countDocuments()).toBe(1);
    });

    it('lets exactly one of several simultaneous registrations for one email succeed', async () => {
      const results = await Promise.allSettled(
        Array.from({ length: 5 }, () =>
          repo.insertUser({ email: 'race@example.com', passwordHash: HASH }),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const r of results.filter((r) => r.status === 'rejected')) {
        expect((r as PromiseRejectedResult).reason).toMatchObject({ code: 'EMAIL_TAKEN' });
      }
      expect(await mongo.db.collection(USERS_COLLECTION).countDocuments()).toBe(1);
    });

    it('does not turn other database errors into EMAIL_TAKEN', async () => {
      const broken = createUserRepository(mongo.client.db('nonexistent_db_for_error'));
      // A document over MongoDB's 16 MB limit fails for a reason other than a duplicate.
      await expect(
        broken.insertUser({ email: 'big@example.com', passwordHash: 'x'.repeat(17 * 1024 * 1024) }),
      ).rejects.not.toMatchObject({ code: 'EMAIL_TAKEN' });
    });
  });

  describe('findById', () => {
    it('returns the public user only: the password hash is never read', async () => {
      const user = await repo.insertUser({ email: 'ann@example.com', passwordHash: HASH });
      const found = await repo.findById(user._id);
      expect(found).toEqual({ _id: user._id, email: 'ann@example.com', createdAt: FIXED_TIME });
      expect(found).not.toHaveProperty('passwordHash');
    });

    it('returns null for an unknown or deleted user', async () => {
      const user = await repo.insertUser({ email: 'gone@example.com', passwordHash: HASH });
      await mongo.db.collection(USERS_COLLECTION).deleteOne({ _id: user._id });
      expect(await repo.findById(user._id)).toBeNull();
      expect(await repo.findById(new ObjectId())).toBeNull();
    });
  });

  describe('findByEmail', () => {
    it('finds a user by email, ignoring case and surrounding spaces', async () => {
      const user = await repo.insertUser({ email: 'ann@example.com', passwordHash: HASH });
      expect((await repo.findByEmail('  Ann@Example.com '))?._id.equals(user._id)).toBe(true);
    });

    it('returns null for an unknown email', async () => {
      expect(await repo.findByEmail('nobody@example.com')).toBeNull();
    });
  });
});
