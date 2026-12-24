import { ComparisonResponseSchema, type ComparisonResponse } from '@seo/shared';
import type { RequestHandler } from 'express';
import { authenticatedOwner } from '../middleware/requireAuth.js';
import type { ComparisonResult, ComparisonService } from '../services/comparisonService.js';
import { keywordId } from './keywordsController.js';
import { sendJson } from './respond.js';

export interface ComparisonController {
  get: RequestHandler;
  compare: RequestHandler;
}

export function createComparisonController(service: ComparisonService): ComparisonController {
  return {
    /** GET /api/keywords/:id/comparison → the latest one, and whether a new one is possible. */
    async get(req, res) {
      const result = await service.getComparison(authenticatedOwner(res), keywordId(req.params.id));
      sendJson(res, 200, ComparisonResponseSchema, toResponse(result));
    },

    /** POST /api/keywords/:id/comparison → reads the pages now; 409 COMPARISON_NOT_POSSIBLE. */
    async compare(req, res) {
      const result = await service.compare(authenticatedOwner(res), keywordId(req.params.id));
      sendJson(res, 200, ComparisonResponseSchema, toResponse(result));
    },
  };
}

function toResponse({ obstacle, comparison }: ComparisonResult): ComparisonResponse {
  return {
    obstacle,
    comparison: comparison && {
      comparedAt: comparison.comparedAt.toISOString(),
      rankedAt: comparison.rankedAt.toISOString(),
      yours: comparison.yours,
      others: comparison.others,
      gaps: comparison.gaps,
    },
  };
}
