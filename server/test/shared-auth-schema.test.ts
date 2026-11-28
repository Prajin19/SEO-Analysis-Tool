import {
  AuthResponseSchema,
  LoginRequestSchema,
  MAX_EMAIL_LENGTH,
  PASSWORD_LIMITS,
  RegisterRequestSchema,
  UserSchema,
} from '@seo/shared';
import { describe, expect, it } from 'vitest';

const bytes = (value: string) => new TextEncoder().encode(value).length;
const register = (password: string, email = 'ann@example.com') =>
  RegisterRequestSchema.safeParse({ email, password });

describe('RegisterRequestSchema: email', () => {
  it('trims and lowercases the email', () => {
    expect(register('correct horse', '  Ann.Lee@Example.COM ').data?.email).toBe(
      'ann.lee@example.com',
    );
  });

  it.each(['', 'not-an-email', 'ann@', '@example.com', 'ann example@x.com'])(
    'rejects %j',
    (email) => {
      expect(register('correct horse', email).success).toBe(false);
    },
  );

  it(`rejects emails longer than ${MAX_EMAIL_LENGTH} characters`, () => {
    const long = `${'a'.repeat(MAX_EMAIL_LENGTH)}@example.com`;
    expect(register('correct horse', long).success).toBe(false);
  });

  it('rejects a missing or non-string email', () => {
    expect(RegisterRequestSchema.safeParse({ password: 'correct horse' }).success).toBe(false);
    expect(RegisterRequestSchema.safeParse({ email: 42, password: 'correct horse' }).success).toBe(
      false,
    );
  });
});

describe('RegisterRequestSchema: password length in UTF-8 bytes', () => {
  it.each([
    ['7 ASCII bytes', 'a'.repeat(7), false],
    ['8 ASCII bytes (minimum)', 'a'.repeat(8), true],
    ['72 ASCII bytes (maximum)', 'a'.repeat(72), true],
    ['73 ASCII bytes', 'a'.repeat(73), false],
    ['4 × "é" = 4 characters but 8 bytes', 'é'.repeat(4), true],
    ['3 × "é" = 6 bytes', 'é'.repeat(3), false],
    ['36 × "é" = 72 bytes', 'é'.repeat(36), true],
    ['37 × "é" = only 37 characters but 74 bytes', 'é'.repeat(37), false],
    ['18 × emoji = 72 bytes', '😀'.repeat(18), true],
    ['19 × emoji = 19 characters but 76 bytes', '😀'.repeat(19), false],
  ])('%s → valid: %s', (_label, password, valid) => {
    expect(register(password).success).toBe(valid);
  });

  it('measures what the limits say they measure', () => {
    expect(bytes('é'.repeat(37))).toBe(74);
    expect(bytes('😀'.repeat(19))).toBe(76);
    expect(PASSWORD_LIMITS).toEqual({ minBytes: 8, maxBytes: 72 });
  });

  it('keeps the password exactly as typed (no trimming)', () => {
    expect(register('  spaces kept  ').data?.password).toBe('  spaces kept  ');
  });

  it('rejects a missing or non-string password', () => {
    expect(RegisterRequestSchema.safeParse({ email: 'ann@example.com' }).success).toBe(false);
    expect(
      RegisterRequestSchema.safeParse({ email: 'ann@example.com', password: 12345678 }).success,
    ).toBe(false);
  });
});

describe('LoginRequestSchema', () => {
  const login = (password: string) =>
    LoginRequestSchema.safeParse({ email: 'Ann@Example.com', password });

  it('normalizes the email like registration does', () => {
    expect(login('whatever1').data?.email).toBe('ann@example.com');
  });

  it('does not enforce the registration minimum (a wrong password is a 401, not a 400)', () => {
    expect(login('short').success).toBe(true);
  });

  it('rejects an empty password and anything over 72 UTF-8 bytes', () => {
    expect(login('').success).toBe(false);
    expect(login('é'.repeat(37)).success).toBe(false);
    expect(login('é'.repeat(36)).success).toBe(true);
  });
});

describe('UserSchema / AuthResponseSchema', () => {
  const user = {
    id: '665f1c2e9b1d4a0012345678',
    email: 'ann@example.com',
    createdAt: '2026-11-28T10:00:00.000Z',
  };

  it('accepts a user and an auth response', () => {
    expect(UserSchema.safeParse(user).success).toBe(true);
    expect(AuthResponseSchema.safeParse({ user }).success).toBe(true);
  });

  it('drops any password hash, so it can never be sent by mistake', () => {
    const parsed = AuthResponseSchema.parse({ user: { ...user, passwordHash: '$2b$12$abc' } });
    expect(parsed.user).not.toHaveProperty('passwordHash');
  });

  it('rejects a malformed id or date', () => {
    expect(UserSchema.safeParse({ ...user, id: 'nope' }).success).toBe(false);
    expect(UserSchema.safeParse({ ...user, createdAt: 'yesterday' }).success).toBe(false);
  });
});
