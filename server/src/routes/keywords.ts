import { Router, type RequestHandler } from 'express';
import type { KeywordsController } from '../controllers/keywordsController.js';

/** /api/keywords: URL → controller wiring only. Every keyword route requires a logged-in user. */
export function createKeywordsRouter(
  controller: KeywordsController,
  requireAuth: RequestHandler,
  createRateLimit: RequestHandler,
): Router {
  const router = Router();
  router.use(requireAuth);
  router.post('/', createRateLimit, controller.create); // per user, after requireAuth
  router.get('/', controller.list);
  router.delete('/:id', controller.remove);
  router.get('/:id/rankings', controller.rankings);
  return router;
}
