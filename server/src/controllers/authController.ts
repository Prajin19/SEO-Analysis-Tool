import {
  AuthResponseSchema,
  LoginRequestSchema,
  RegisterRequestSchema,
  type User,
} from '@seo/shared';
import type { RequestHandler, Response } from 'express';
import {
  clearSessionCookieOptions,
  createSessionToken,
  SESSION_COOKIE,
  sessionCookieOptions,
  type SessionConfig,
} from '../lib/session.js';
import { authenticatedUser } from '../middleware/requireAuth.js';
import type { PublicUser } from '../models/userRepository.js';
import type { AuthService } from '../services/authService.js';
import { isClientGone, parseRequest, sendJson } from './respond.js';

/**
 * HTTP handlers for accounts and sessions.
 * The session token travels only in the httpOnly cookie, never in a response body.
 */
export interface AuthController {
  register: RequestHandler;
  login: RequestHandler;
  logout: RequestHandler;
  me: RequestHandler;
}

export function createAuthController(service: AuthService, session: SessionConfig): AuthController {
  async function startSession(res: Response, user: PublicUser): Promise<void> {
    const token = await createSessionToken(user._id, session.key);
    res.cookie(SESSION_COOKIE, token, sessionCookieOptions(session.secureCookies));
  }

  return {
    /** POST /api/auth/register → 201 { user } and a session cookie; 409 EMAIL_TAKEN. */
    async register(req, res) {
      const input = parseRequest(RegisterRequestSchema, req.body);
      const user = await service.register(input);
      await startSession(res, user);
      sendJson(res, 201, AuthResponseSchema, { user: toUser(user) });
    },

    /** POST /api/auth/login → 200 { user } and a session cookie; 401 INVALID_CREDENTIALS. */
    async login(req, res) {
      const input = parseRequest(LoginRequestSchema, req.body);
      const user = await service.verifyCredentials(input);
      await startSession(res, user);
      sendJson(res, 200, AuthResponseSchema, { user: toUser(user) });
    },

    /**
     * POST /api/auth/logout → 204, clearing the cookie. Works with or without a valid
     * session, so logging out twice is harmless.
     */
    logout(_req, res) {
      res.clearCookie(SESSION_COOKIE, clearSessionCookieOptions(session.secureCookies));
      if (!isClientGone(res)) res.status(204).end();
    },

    /** GET /api/auth/me → 200 { user } (behind requireAuth). */
    me(_req, res) {
      sendJson(res, 200, AuthResponseSchema, { user: toUser(authenticatedUser(res)) });
    },
  };
}

/** Public user → API shape (string id, ISO date). */
function toUser(user: PublicUser): User {
  return {
    id: user._id.toHexString(),
    email: user.email,
    createdAt: user.createdAt.toISOString(),
  };
}
