import {
  LoginRequestSchema,
  RegisterRequestSchema,
  type LoginRequest,
  type RegisterRequest,
} from '@seo/shared';
import * as bcrypt from 'bcryptjs';
import type { z } from 'zod';
import { AppError } from '../lib/errors.js';
import type { PublicUser, UserDocument, UserRepository } from '../models/userRepository.js';

/**
 * Registration and login credential checks.
 *
 * - Passwords are hashed with bcrypt (cost 12, about 250 ms). Only the hash is stored.
 * - Nothing that leaves this service contains the hash: every result is a `PublicUser`.
 * - Login failures look identical whether the email is unknown or the password is wrong:
 *   same code, same message, and the same work. For an unknown email, the password is
 *   still compared against a dummy hash of the same cost, so response time doesn't reveal
 *   whether an account exists.
 * - Nothing here logs. Passwords and hashes must never reach a log.
 *
 * Sessions (JWT + cookie) are created by the caller from the returned user (next step).
 */

/** bcrypt work factor in production. Each +1 doubles the time an attacker needs per guess. */
export const BCRYPT_COST = 12;

/** The single error for every failed login, so callers can't tell the two cases apart. */
export const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password';

export interface PasswordHasher {
  hash(password: string, cost: number): Promise<string>;
  compare(password: string, hash: string): Promise<boolean>;
}

export interface AuthServiceDeps {
  users: UserRepository;
  /** bcrypt work factor; tests use a low value to stay fast. */
  bcryptCost?: number;
  /** Hashing implementation (default: bcryptjs); tests may spy on it. */
  hasher?: PasswordHasher;
}

export interface AuthService {
  /**
   * @throws AppError VALIDATION_ERROR for invalid input
   * @throws AppError EMAIL_TAKEN if the email is already registered
   */
  register(input: RegisterRequest): Promise<PublicUser>;
  /** @throws AppError INVALID_CREDENTIALS for an unknown email or a wrong password */
  verifyCredentials(input: LoginRequest): Promise<PublicUser>;
}

const bcryptHasher: PasswordHasher = {
  hash: (password, cost) => bcrypt.hash(password, cost),
  compare: (password, hash) => bcrypt.compare(password, hash),
};

export function createAuthService({
  users,
  bcryptCost = BCRYPT_COST,
  hasher = bcryptHasher,
}: AuthServiceDeps): AuthService {
  // A hash with the same cost as real ones, used to spend the same time on unknown emails.
  // It is created right away, not on the first unknown-email login: otherwise that first
  // request would also pay for creating it and take about twice as long. A failure is
  // caught here (so it can't become an unhandled rejection) and surfaces on the next login.
  const dummyHash = Promise.resolve(hasher.hash('dummy password for unknown accounts', bcryptCost));
  dummyHash.catch(() => {});

  return {
    async register(input) {
      const { email, password } = validate(RegisterRequestSchema, input);
      assertNotTruncated(password);
      const passwordHash = await hasher.hash(password, bcryptCost);
      return toPublicUser(await users.insertUser({ email, passwordHash }));
    },

    async verifyCredentials(input) {
      const { email, password } = validate(LoginRequestSchema, input);
      assertNotTruncated(password);
      const user = await users.findByEmail(email);

      // Always do exactly one bcrypt comparison, whether or not the account exists.
      const matches = await hasher.compare(password, user?.passwordHash ?? (await dummyHash));
      if (!user || !matches) {
        throw new AppError('INVALID_CREDENTIALS', INVALID_CREDENTIALS_MESSAGE);
      }
      return toPublicUser(user);
    },
  };
}

/** Copies only the public fields, so the hash can't come along by accident. */
function toPublicUser(user: UserDocument): PublicUser {
  return { _id: user._id, email: user.email, createdAt: user.createdAt };
}

/**
 * Validates with the shared schema (which also normalizes the email). The API layer checks
 * this too, but the service doesn't rely on that for its security rules (e.g. the 72-byte
 * limit). The error has the same shape as the API layer's validation errors.
 */
function validate<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issues = result.error.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));
  throw new AppError('VALIDATION_ERROR', issues[0]?.message ?? 'Invalid input', { issues });
}

/** Second line of defence behind the schema: bcrypt must never silently cut a password. */
function assertNotTruncated(password: string): void {
  if (bcrypt.truncates(password)) {
    throw new AppError('VALIDATION_ERROR', 'password must be at most 72 bytes (UTF-8)');
  }
}
