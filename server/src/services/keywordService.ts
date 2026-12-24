import type { CreateKeywordRequest } from '@seo/shared';
import type { ObjectId } from 'mongodb';
import { AppError } from '../lib/errors.js';
import type { KeywordDocument, KeywordRepository } from '../models/keywordRepository.js';
import type { RankingRepository, RankingSnapshotDocument } from '../models/rankingRepository.js';
import type { Owner } from '../models/scanRepository.js';
import { hostMatchesDomain } from '../rank/position.js';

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
 * - A keyword can be linked to one page of its domain. That page is scanned right away and then
 *   once a day, so that changes to it can be compared with the ranking. A failed enqueue is
 *   handled the same way: the next daily run scans it.
 */

/** Enqueues one keyword's rank check for the current slot. */
export type EnqueueRankCheck = (keywordId: ObjectId) => Promise<void>;

/** Queues today's scan of a linked page. */
export type EnqueuePageScan = (owner: Owner, url: string) => Promise<void>;

export interface KeywordService {
  /** @throws AppError KEYWORD_EXISTS or KEYWORD_LIMIT */
  createKeyword(owner: Owner, input: CreateKeywordRequest): Promise<KeywordDocument>;
  listKeywords(owner: Owner): Promise<KeywordDocument[]>;
  /** @throws AppError NOT_FOUND if the keyword isn't the owner's */
  deleteKeyword(owner: Owner, id: ObjectId): Promise<void>;
  /**
   * Links the page to watch, or unlinks it with null.
   * @throws AppError NOT_FOUND if the keyword isn't the owner's
   * @throws AppError VALIDATION_ERROR if the page isn't on the keyword's domain
   */
  setPage(owner: Owner, id: ObjectId, url: string | null): Promise<KeywordDocument>;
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
  /** null only where page scans are deliberately not running, as above. */
  enqueuePageScan: EnqueuePageScan | null;
  logError: (message: string, err: unknown) => void;
}

const notFound = () => new AppError('NOT_FOUND', 'Keyword not found');

export function createKeywordService({
  keywords,
  rankings,
  enqueueRankCheck,
  enqueuePageScan,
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

    async setPage(owner, id, url) {
      const keyword = await keywords.findByOwner(owner, id);
      if (!keyword) throw notFound();
      // The rank check matches hosts the same way, so any page that can rank can be linked.
      if (url !== null && !hostMatchesDomain(new URL(url).hostname, keyword.targetDomain)) {
        throw new AppError('VALIDATION_ERROR', `The page must be on ${keyword.targetDomain}`);
      }
      const updated = await keywords.setPage(owner, id, url);
      if (!updated) throw notFound(); // deleted in the meantime
      if (url !== null && enqueuePageScan) {
        try {
          await enqueuePageScan(owner, url);
        } catch (err) {
          // The link is stored: the next daily run will scan the page.
          logError('Could not queue the first scan of a linked page', err);
        }
      }
      return updated;
    },

    async listRankings(owner, id, { from, to }) {
      if (!(await keywords.findByOwner(owner, id))) throw notFound();
      return rankings.listForKeyword(owner, id, { from, to });
    },
  };
}
