import { Router, type RequestHandler } from 'express';
import type { AuthController } from '../controllers/authController.js';

/** /api/auth: URL → controller wiring only. */
export function createAuthRouter(
  controller: AuthController,
  requireAuth: RequestHandler,
  authRateLimit: RequestHandler,
): Router {
  const router = Router();
  // Login and register share one per-IP limit; logout and /me aren't limited.
  router.post('/register', authRateLimit, controller.register);
  router.post('/login', authRateLimit, controller.login);
  router.post('/logout', controller.logout);
  router.get('/me', requireAuth, controller.me);
  return router;
}
