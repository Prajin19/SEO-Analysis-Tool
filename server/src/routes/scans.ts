import { Router } from 'express';
import type { ScansController } from '../controllers/scansController.js';

/** /api/scans: URL → controller wiring only. */
export function createScansRouter(controller: ScansController): Router {
  const router = Router();
  router.post('/', controller.create);
  router.get('/', controller.list);
  router.get('/:id', controller.get);
  return router;
}
