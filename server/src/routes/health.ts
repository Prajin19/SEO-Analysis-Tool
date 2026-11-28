import { Router, type RequestHandler } from 'express';

/** /api/health: URL → controller wiring only. */
export function createHealthRouter(controller: { check: RequestHandler }): Router {
  const router = Router();
  router.get('/', controller.check);
  return router;
}
