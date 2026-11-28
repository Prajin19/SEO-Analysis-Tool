import { MongoServerError, ObjectId, type Db } from 'mongodb';
import { USERS_COLLECTION } from '../db/mongo.js';
import { AppError } from '../lib/errors.js';

/**
 * The only code that reads or writes the `users` collection (the "models" layer).
 *
 * The password hash is stored here and nowhere else. It's part of `UserDocument` only so
 * the auth service can verify a login. `PublicUser` (no hash) is what leaves the service.
 */

/** A user as stored in MongoDB. */
export interface UserDocument {
  _id: ObjectId;
  /** Normalized: trimmed and lowercased. Unique (index `email_1`). */
  email: string;
  /** bcrypt hash. Never returned by the API, never logged. */
  passwordHash: string;
  createdAt: Date;
}

/** A user without the password hash: the only shape that may leave the auth service. */
export type PublicUser = Omit<UserDocument, 'passwordHash'>;

export interface UserRepository {
  /** @throws AppError EMAIL_TAKEN if an account with this email already exists. */
  insertUser(user: { email: string; passwordHash: string }): Promise<UserDocument>;
  findByEmail(email: string): Promise<UserDocument | null>;
  /**
   * For session checks. Returns the user WITHOUT the password hash: the hash is never even
   * read from the database for this lookup.
   */
  findById(id: ObjectId): Promise<PublicUser | null>;
}

/** MongoDB's error code for a unique-index violation. */
const DUPLICATE_KEY = 11000;

/** The same normalization the shared schema applies, repeated here as a safety net. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** @param now Clock used for timestamps; injectable so tests are deterministic. */
export function createUserRepository(
  db: Db,
  { now = () => new Date() }: { now?: () => Date } = {},
): UserRepository {
  const users = db.collection<UserDocument>(USERS_COLLECTION);

  return {
    async insertUser({ email, passwordHash }) {
      const doc: UserDocument = {
        _id: new ObjectId(),
        email: normalizeEmail(email),
        passwordHash,
        createdAt: now(),
      };
      try {
        await users.insertOne(doc);
      } catch (err) {
        // Relies on the unique index rather than a check-then-insert, which could race.
        if (err instanceof MongoServerError && err.code === DUPLICATE_KEY) {
          throw new AppError('EMAIL_TAKEN', 'An account with this email already exists');
        }
        throw err;
      }
      return doc;
    },

    findByEmail: (email) => users.findOne({ email: normalizeEmail(email) }),

    findById: (id) =>
      users.findOne<PublicUser>({ _id: id }, { projection: { _id: 1, email: 1, createdAt: 1 } }),
  };
}
