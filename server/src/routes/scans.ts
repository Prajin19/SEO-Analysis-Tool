import { Router, type RequestHandler } from 'express';
import type { ScansController } from '../controllers/scansController.js';

/** /api/scans: URL → controller wiring only. Every scan route requires a logged-in user. */
export function createScansRouter(
  controller: ScansController,
  requireAuth: RequestHandler,
  scanRateLimit: RequestHandler,
): Router {
  const router = Router();
  router.use(requireAuth);
  router.post('/', scanRateLimit, controller.create); // per user, after requireAuth
  router.get('/', controller.list);
  router.get('/trends', controller.trends); // before /:id, which would match it too
  router.get('/:id', controller.get);
  return router;
}
