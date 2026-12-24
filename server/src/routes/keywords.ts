import { Router, type RequestHandler } from 'express';
import type { ChangesController } from '../controllers/changesController.js';
import type { KeywordsController } from '../controllers/keywordsController.js';

/** /api/keywords: URL → controller wiring only. Every keyword route requires a logged-in user. */
export function createKeywordsRouter(
  controller: KeywordsController,
  changes: ChangesController,
  requireAuth: RequestHandler,
  createRateLimit: RequestHandler,
  pageRateLimit: RequestHandler,
): Router {
  const router = Router();
  router.use(requireAuth);
  router.post('/', createRateLimit, controller.create); // per user, after requireAuth
  router.get('/', controller.list);
  router.delete('/:id', controller.remove);
  router.put('/:id/page', pageRateLimit, controller.setPage);
  router.get('/:id/rankings', controller.rankings);
  router.get('/:id/changes', changes.list);
  return router;
}
