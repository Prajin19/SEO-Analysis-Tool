import * as bcrypt from 'bcryptjs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureUserIndexes, USERS_COLLECTION } from '../../src/db/mongo.js';
import { createUserRepository, type UserRepository } from '../../src/models/userRepository.js';
import {
  BCRYPT_COST,
  createAuthService,
  INVALID_CREDENTIALS_MESSAGE,
  type PasswordHasher,
} from '../../src/services/authService.js';
import {
  MEMORY_MONGO_STARTUP_TIMEOUT_MS,
  startMemoryMongo,
  type MemoryMongo,
} from '../helpers/memoryMongo.js';

const TEST_COST = 4; // bcrypt's minimum, to keep tests fast; production uses BCRYPT_COST
const EMAIL = 'ann@example.com';
const PASSWORD = 'correct horse battery';

describe('authService (in-memory MongoDB)', () => {
  let mongo: MemoryMongo;
  let users: UserRepository;

  beforeAll(async () => {
    mongo = await startMemoryMongo();
    await ensureUserIndexes(mongo.db);
    users = createUserRepository(mongo.db);
  }, MEMORY_MONGO_STARTUP_TIMEOUT_MS);

  afterAll(() => mongo?.stop());

  beforeEach(async () => {
    await mongo.db.collection(USERS_COLLECTION).deleteMany({});
  });

  // Nothing in the auth service may log; a password or hash in a log is a leak.
  const consoleSpies: ReturnType<typeof vi.spyOn>[] = [];
  beforeEach(() => {
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      consoleSpies.push(vi.spyOn(console, method));
    }
  });
  afterEach(() => {
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
    for (const spy of consoleSpies.splice(0)) spy.mockRestore();
  });

  const service = (hasher?: PasswordHasher) =>
    createAuthService({ users, bcryptCost: TEST_COST, hasher });
  const storedUser = () => mongo.db.collection(USERS_COLLECTION).findOne({ email: EMAIL });

  describe('register', () => {
    it('stores a bcrypt hash, not the password, and returns the user without the hash', async () => {
      const user = await service().register({ email: '  Ann@Example.com ', password: PASSWORD });

      expect(user).toEqual({ _id: user._id, email: EMAIL, createdAt: user.createdAt });
      expect(user).not.toHaveProperty('passwordHash');

      const stored = await storedUser();
      expect(stored?.passwordHash).toMatch(/^\$2[aby]\$04\$.{53}$/); // a bcrypt hash at cost 4
      expect(stored?.passwordHash).not.toContain(PASSWORD);
      expect(await bcrypt.compare(PASSWORD, stored?.passwordHash as string)).toBe(true);
      expect(await bcrypt.compare('wrong password', stored?.passwordHash as string)).toBe(false);
    });

    it('uses a fresh salt each time: the same password gives different hashes', async () => {
      await service().register({ email: 'a@example.com', password: PASSWORD });
      await service().register({ email: 'b@example.com', password: PASSWORD });
      const [a, b] = await mongo.db.collection(USERS_COLLECTION).find().toArray();
      expect(a?.passwordHash).not.toBe(b?.passwordHash);
    });

    it('rejects a duplicate email with EMAIL_TAKEN, ignoring case', async () => {
      await service().register({ email: EMAIL, password: PASSWORD });
      await expect(
        service().register({ email: 'ANN@example.com', password: 'another password' }),
      ).rejects.toMatchObject({ code: 'EMAIL_TAKEN' });
    });

    it.each([
      ['a short password (7 bytes)', { email: EMAIL, password: 'a'.repeat(7) }],
      ['a password over 72 bytes', { email: EMAIL, password: 'a'.repeat(73) }],
      ['37 × "é" (37 characters, 74 bytes)', { email: EMAIL, password: 'é'.repeat(37) }],
      ['an invalid email', { email: 'not-an-email', password: PASSWORD }],
      ['a missing password', { email: EMAIL } as never],
    ])('rejects %s with VALIDATION_ERROR and stores nothing', async (_label, input) => {
      const hasher = { hash: vi.fn(() => Promise.resolve('dummy-hash')), compare: vi.fn() };
      const svc = service(hasher);
      hasher.hash.mockClear(); // ignore the dummy hash created at startup
      await expect(svc.register(input)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(hasher.hash).not.toHaveBeenCalled(); // the invalid password was never hashed
      expect(await mongo.db.collection(USERS_COLLECTION).countDocuments()).toBe(0);
    });

    it(`uses bcrypt cost ${BCRYPT_COST} by default`, async () => {
      expect(BCRYPT_COST).toBe(12);
      await createAuthService({ users }).register({ email: EMAIL, password: PASSWORD });
      expect((await storedUser())?.passwordHash).toMatch(/^\$2[aby]\$12\$/);
    });
  });

  describe('verifyCredentials', () => {
    beforeEach(async () => {
      await service().register({ email: EMAIL, password: PASSWORD });
    });

    it('returns the user (without the hash) for the right password, ignoring email case', async () => {
      const user = await service().verifyCredentials({
        email: 'ANN@Example.com',
        password: PASSWORD,
      });
      expect(user.email).toBe(EMAIL);
      expect(user).not.toHaveProperty('passwordHash');
    });

    it('treats the password as case- and space-sensitive', async () => {
      for (const attempt of [PASSWORD.toUpperCase(), ` ${PASSWORD}`, `${PASSWORD} `]) {
        await expect(
          service().verifyCredentials({ email: EMAIL, password: attempt }),
        ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
      }
    });

    it('fails identically for an unknown email and a wrong password', async () => {
      const capture = (password: string, email: string) =>
        service()
          .verifyCredentials({ email, password })
          .then(
            () => null,
            (err: unknown) => err,
          );
      const wrongPassword = (await capture('wrong password', EMAIL)) as Record<string, unknown>;
      const unknownEmail = (await capture(PASSWORD, 'nobody@example.com')) as Record<
        string,
        unknown
      >;

      expect(wrongPassword).toMatchObject({
        code: 'INVALID_CREDENTIALS',
        message: INVALID_CREDENTIALS_MESSAGE,
      });
      for (const key of ['name', 'code', 'message', 'details'] as const) {
        expect(unknownEmail[key]).toEqual(wrongPassword[key]);
      }
    });

    it('does the same bcrypt work for an unknown email as for a wrong password (timing)', async () => {
      const hash = vi.fn((p: string, c: number) => bcrypt.hash(p, c));
      const compare = vi.fn((password: string, h: string) => bcrypt.compare(password, h));
      const svc = service({ hash, compare });

      // The dummy hash is created when the service starts, before any request…
      expect(hash).toHaveBeenCalledTimes(1);
      expect(hash).toHaveBeenCalledWith(expect.any(String), TEST_COST);
      await new Promise((resolve) => setTimeout(resolve, 50)); // let it finish, as at startup

      // …so the FIRST unknown-email login is not slower: it only compares.
      await svc
        .verifyCredentials({ email: 'nobody@example.com', password: 'wrong password' })
        .catch(() => {});
      await svc.verifyCredentials({ email: EMAIL, password: 'wrong password' }).catch(() => {});
      expect(hash).toHaveBeenCalledTimes(1); // no extra hashing during logins

      // Exactly one comparison each, both against a real bcrypt hash of the same cost.
      expect(compare).toHaveBeenCalledTimes(2);
      const [dummyHash, realHash] = compare.mock.calls.map(([, h]) => h);
      expect(dummyHash).toMatch(/^\$2[aby]\$04\$/);
      expect(realHash).toMatch(/^\$2[aby]\$04\$/);
      expect(dummyHash).not.toBe(realHash);
    });

    it('a failure creating the dummy hash is not an unhandled rejection; it surfaces on login', async () => {
      const unhandled = vi.fn();
      process.on('unhandledRejection', unhandled);
      try {
        const svc = service({
          hash: () => Promise.reject(new Error('hashing unavailable')),
          compare: vi.fn(),
        });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(unhandled).not.toHaveBeenCalled();
        await expect(
          svc.verifyCredentials({ email: 'nobody@example.com', password: 'whatever1' }),
        ).rejects.toThrow('hashing unavailable');
      } finally {
        process.off('unhandledRejection', unhandled);
      }
    });

    it('rejects a password over 72 bytes as a validation error before any lookup', async () => {
      const hasher = { hash: vi.fn(() => Promise.resolve('dummy-hash')), compare: vi.fn() };
      await expect(
        service(hasher).verifyCredentials({ email: EMAIL, password: 'é'.repeat(37) }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(hasher.compare).not.toHaveBeenCalled();
    });

    it('rejects a malformed request as a validation error', async () => {
      await expect(
        service().verifyCredentials({ email: 'not-an-email', password: PASSWORD }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    });
  });
});
