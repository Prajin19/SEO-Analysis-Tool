import { ChangeListResponseSchema } from '@seo/shared';
import type { RequestHandler } from 'express';
import { authenticatedOwner } from '../middleware/requireAuth.js';
import type { ChangesService } from '../services/changesService.js';
import { keywordId } from './keywordsController.js';
import { sendJson } from './respond.js';

export interface ChangesController {
  list: RequestHandler;
}

export function createChangesController(service: ChangesService): ChangesController {
  return {
    /** GET /api/keywords/:id/changes → the watched page's changes with verdicts, newest first. */
    async list(req, res) {
      const { pageUrl, firstScanAt, lastScanAt, items } = await service.listChanges(
        authenticatedOwner(res),
        keywordId(req.params.id),
      );
      sendJson(res, 200, ChangeListResponseSchema, {
        pageUrl,
        firstScanAt: firstScanAt?.toISOString() ?? null,
        lastScanAt: lastScanAt?.toISOString() ?? null,
        items,
      });
    },
  };
}
