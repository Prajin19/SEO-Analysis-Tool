import {
  CreateKeywordRequestSchema,
  KeywordListResponseSchema,
  KeywordSchema,
  LinkPageRequestSchema,
  RankingHistoryQuerySchema,
  RankingListResponseSchema,
  type Keyword,
  type RankingSnapshot,
} from '@seo/shared';
import type { RequestHandler } from 'express';
import { AppError } from '../lib/errors.js';
import { authenticatedOwner } from '../middleware/requireAuth.js';
import type { KeywordDocument } from '../models/keywordRepository.js';
import type { RankingSnapshotDocument } from '../models/rankingRepository.js';
import { parseObjectId } from '../models/scanRepository.js';
import type { KeywordService } from '../services/keywordService.js';
import { parseRequest, sendJson } from './respond.js';

/**
 * HTTP handlers for keywords: validate input, call the service, shape and validate the
 * response. Every call passes the logged-in user as owner (these routes sit behind
 * requireAuth). Responses never include internal fields: the lease (claimRunId, claimToken,
 * claimedAt), the owner (userId), the cap slot, or lastRunId.
 */

export interface KeywordsController {
  create: RequestHandler;
  list: RequestHandler;
  remove: RequestHandler;
  setPage: RequestHandler;
  rankings: RequestHandler;
}

/** A malformed id is treated like an unknown one (404), as for scans. */
export function keywordId(value: unknown) {
  const id = parseObjectId(String(value));
  if (!id) throw new AppError('NOT_FOUND', 'Keyword not found');
  return id;
}

export function createKeywordsController(service: KeywordService): KeywordsController {
  return {
    /** POST /api/keywords → 201 { keyword }; 409 KEYWORD_EXISTS; 422 KEYWORD_LIMIT. */
    async create(req, res) {
      const input = parseRequest(CreateKeywordRequestSchema, req.body);
      const keyword = await service.createKeyword(authenticatedOwner(res), input);
      sendJson(res, 201, KeywordSchema, toKeyword(keyword));
    },

    /** GET /api/keywords → the user's keywords, oldest first. */
    async list(_req, res) {
      const items = await service.listKeywords(authenticatedOwner(res));
      sendJson(res, 200, KeywordListResponseSchema, { items: items.map(toKeyword) });
    },

    /** DELETE /api/keywords/:id → 204. Its ranking history stays stored (append-only). */
    async remove(req, res) {
      await service.deleteKeyword(authenticatedOwner(res), keywordId(req.params.id));
      res.status(204).end();
    },

    /** PUT /api/keywords/:id/page { url } → 200 with the keyword; url null stops watching. */
    async setPage(req, res) {
      const id = keywordId(req.params.id);
      const { url } = parseRequest(LinkPageRequestSchema, req.body);
      const keyword = await service.setPage(authenticatedOwner(res), id, url);
      sendJson(res, 200, KeywordSchema, toKeyword(keyword));
    },

    /** GET /api/keywords/:id/rankings?from=&to= → newest first (both bounds inclusive). */
    async rankings(req, res) {
      const id = keywordId(req.params.id);
      const query = parseRequest(RankingHistoryQuerySchema, req.query);
      const items = await service.listRankings(authenticatedOwner(res), id, {
        from: query.from ? new Date(query.from) : undefined,
        to: query.to ? new Date(query.to) : undefined,
      });
      sendJson(res, 200, RankingListResponseSchema, { items: items.map(toSnapshot) });
    },
  };
}

function toKeyword(doc: KeywordDocument): Keyword {
  return {
    id: doc._id.toHexString(),
    term: doc.term,
    targetDomain: doc.targetDomain,
    country: doc.country,
    active: doc.active,
    createdAt: doc.createdAt.toISOString(),
    nextCheckAt: doc.nextCheckAt.toISOString(),
    lastCheckedAt: doc.lastCheckedAt?.toISOString() ?? null,
    lastPosition: doc.lastPosition,
    pageUrl: doc.pageUrl ?? null,
  };
}

function toSnapshot(doc: RankingSnapshotDocument): RankingSnapshot {
  return {
    slotStart: doc.slotStart.toISOString(),
    checkedAt: doc.checkedAt.toISOString(),
    position: doc.position,
    url: doc.url,
  };
}
