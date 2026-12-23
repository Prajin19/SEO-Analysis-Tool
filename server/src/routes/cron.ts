import { Router, type RequestHandler } from 'express';

/** /api/cron: URL → controller wiring only. The controller checks the scheduler's secret. */
export function createCronRouter(controller: { daily: RequestHandler }): Router {
  const router = Router();
  router.get('/daily', controller.daily);
  return router;
}
