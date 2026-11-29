import type { CreateKeywordRequest } from '@seo/shared';
import type { ObjectId } from 'mongodb';
import { AppError } from '../lib/errors.js';
import type { KeywordDocument, KeywordRepository } from '../models/keywordRepository.js';
import type { RankingRepository, RankingSnapshotDocument } from '../models/rankingRepository.js';
import type { Owner } from '../models/scanRepository.js';

/**
 * Keyword tracking for one logged-in user: the business rules behind /api/keywords.
 *
 * - Everything is owner-scoped: another user's keyword behaves exactly like one that doesn't
 *   exist (404), so ids can't be probed.
 * - Creating a keyword stores it (the repository enforces the 3-keyword limit and duplicate
 *   detection atomically), then enqueues its first check for the current slot.
 * - If that enqueue fails, the keyword is still created and the request still succeeds: it is
 *   stored as due, so the next scheduler tick (or the next startup) enqueues it. The failure
 *   is logged.
 */

/** Enqueues one keyword's rank check for the current slot. */
export type EnqueueRankCheck = (keywordId: ObjectId) => Promise<void>;

export interface KeywordService {
  /** @throws AppError KEYWORD_EXISTS or KEYWORD_LIMIT */
  createKeyword(owner: Owner, input: CreateKeywordRequest): Promise<KeywordDocument>;
  listKeywords(owner: Owner): Promise<KeywordDocument[]>;
  /** @throws AppError NOT_FOUND if the keyword isn't the owner's */
  deleteKeyword(owner: Owner, id: ObjectId): Promise<void>;
  /** Newest first. @throws AppError NOT_FOUND if the keyword isn't the owner's */
  listRankings(
    owner: Owner,
    id: ObjectId,
    range: { from?: Date; to?: Date },
  ): Promise<RankingSnapshotDocument[]>;
}

export interface KeywordServiceDeps {
  keywords: KeywordRepository;
  rankings: RankingRepository;
  /**
   * Required, so a caller must decide explicitly: a function in the API server, or `null`
   * only where rank tracking is deliberately not running (HTTP tests without Redis).
   */
  enqueueRankCheck: EnqueueRankCheck | null;
  logError: (message: string, err: unknown) => void;
}

const notFound = () => new AppError('NOT_FOUND', 'Keyword not found');

export function createKeywordService({
  keywords,
  rankings,
  enqueueRankCheck,
  logError,
}: KeywordServiceDeps): KeywordService {
  return {
    async createKeyword(owner, input) {
      const keyword = await keywords.create(owner, input);
      if (enqueueRankCheck) {
        try {
          await enqueueRankCheck(keyword._id);
        } catch (err) {
          // The keyword is stored and due: the next tick or startup will enqueue it.
          logError('Could not enqueue the first rank check for a new keyword', err);
        }
      }
      return keyword;
    },

    listKeywords: (owner) => keywords.listByOwner(owner),

    async deleteKeyword(owner, id) {
      if (!(await keywords.deleteByOwner(owner, id))) throw notFound();
    },

    async listRankings(owner, id, { from, to }) {
      if (!(await keywords.findByOwner(owner, id))) throw notFound();
      return rankings.listForKeyword(owner, id, { from, to });
    },
  };
}
