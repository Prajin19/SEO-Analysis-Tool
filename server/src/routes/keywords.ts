import { Router, type RequestHandler } from 'express';
import type { ChangesController } from '../controllers/changesController.js';
import type { ComparisonController } from '../controllers/comparisonController.js';
import type { KeywordsController } from '../controllers/keywordsController.js';

/** /api/keywords: URL → controller wiring only. Every keyword route requires a logged-in user. */
export function createKeywordsRouter(
  controller: KeywordsController,
  changes: ChangesController,
  comparison: ComparisonController,
  requireAuth: RequestHandler,
  createRateLimit: RequestHandler,
  pageRateLimit: RequestHandler,
  comparisonRateLimit: RequestHandler,
): Router {
  const router = Router();
  router.use(requireAuth);
  router.post('/', createRateLimit, controller.create); // per user, after requireAuth
  router.get('/', controller.list);
  router.delete('/:id', controller.remove);
  router.put('/:id/page', pageRateLimit, controller.setPage);
  router.get('/:id/rankings', controller.rankings);
  router.get('/:id/changes', changes.list);
  router.get('/:id/comparison', comparison.get);
  router.post('/:id/comparison', comparisonRateLimit, comparison.compare);
  return router;
}
