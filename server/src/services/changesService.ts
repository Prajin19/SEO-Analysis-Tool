import {
  ALGORITHM_UPDATES,
  CHANGES_DAYS,
  findChangeEvents,
  judgeHistory,
  UPDATES_CHECKED_ON,
  VERDICT_RULES,
  type AlgorithmUpdate,
  type JudgedChange,
  type RankCheck,
} from '@seo/shared';
import type { ObjectId } from 'mongodb';
import { AppError } from '../lib/errors.js';
import type { KeywordRepository } from '../models/keywordRepository.js';
import type { RankingRepository } from '../models/rankingRepository.js';
import type { Owner, ScanRepository } from '../models/scanRepository.js';

/**
 * "Did my fix work?": the changes to a keyword's watched page, each with a verdict on whether the
 * ranking moved afterwards. The rules live in `@seo/shared` (changes.ts, verdict.ts, judgeHistory.ts); this service
 * only gathers what they need.
 *
 * Verdicts are worked out on request, not stored. Scans and positions never change, so the answer
 * is the same each time, except when it should differ: more days have been checked, the list of
 * Google updates was brought up to date, or a rule changed.
 */

const DAY_MS = 86_400_000;
/**
 * Judging the oldest change shown needs data from before it: the days it is compared with, and
 * any earlier change still settling then. Each edit can be up to `maxGapDays` older than its scan.
 */
const EXTRA_DAYS =
  VERDICT_RULES.windowDays + VERDICT_RULES.settlingDays + 2 * VERDICT_RULES.maxGapDays;
/** Three a day for the whole period; with more scans than this, the oldest are left out. */
const MAX_SCANS = 3 * (CHANGES_DAYS + EXTRA_DAYS);

export interface PageHistory {
  pageUrl: string | null;
  /** The oldest and newest scans compared; null without any. */
  firstScanAt: Date | null;
  lastScanAt: Date | null;
  /** Newest first. */
  items: JudgedChange[];
}

export interface ChangesService {
  /** @throws AppError NOT_FOUND if the keyword isn't the owner's */
  listChanges(owner: Owner, keywordId: ObjectId): Promise<PageHistory>;
}

export interface ChangesServiceDeps {
  keywords: KeywordRepository;
  rankings: RankingRepository;
  scans: ScanRepository;
  /** Overrides for tests. */
  now?: () => Date;
  updates?: readonly AlgorithmUpdate[];
  updatesCheckedOn?: string;
}

export function createChangesService({
  keywords,
  rankings,
  scans,
  now = () => new Date(),
  updates = ALGORITHM_UPDATES,
  updatesCheckedOn = UPDATES_CHECKED_ON,
}: ChangesServiceDeps): ChangesService {
  return {
    async listChanges(owner, keywordId) {
      const mine = await keywords.listByOwner(owner);
      const keyword = mine.find(({ _id }) => _id.equals(keywordId));
      if (!keyword) throw new AppError('NOT_FOUND', 'Keyword not found');
      const pageUrl = keyword.pageUrl ?? null;
      if (pageUrl === null) return { pageUrl, firstScanAt: null, lastScanAt: null, items: [] };

      // A keyword watching the same page moves with the same edits, so it is no comparison.
      const others = mine.filter((k) => k !== keyword && k.pageUrl !== pageUrl);
      const time = now();
      const from = new Date(time.getTime() - (CHANGES_DAYS + EXTRA_DAYS) * DAY_MS);
      const [pageScans, positions] = await Promise.all([
        scans.listCompleted(owner, { url: pageUrl, from, limit: MAX_SCANS }),
        rankings.listPositions(owner, [keywordId, ...others.map((k) => k._id)], from),
      ]);
      const checksOf = (id: ObjectId): RankCheck[] =>
        positions
          .filter((row) => row.keywordId.equals(id))
          .map(({ checkedAt, position }) => ({ checkedAt: checkedAt.toISOString(), position }));

      const events = findChangeEvents(
        pageScans.map(({ completedAt, result }) => ({
          completedAt: completedAt.toISOString(),
          result,
        })),
      );
      const oldestShown = time.getTime() - CHANGES_DAYS * DAY_MS;
      const items = judgeHistory({
        events,
        checks: checksOf(keywordId),
        others: others.map((k) => ({ term: k.term, checks: checksOf(k._id) })),
        now: time,
        updates,
        updatesCheckedOn,
      })
        .filter((change) => Date.parse(change.seenAt) >= oldestShown)
        .reverse();

      const scanTimes = pageScans.map((scan) => scan.completedAt.getTime());
      const scanAt = (pick: (...times: number[]) => number) =>
        scanTimes.length > 0 ? new Date(pick(...scanTimes)) : null;
      return { pageUrl, firstScanAt: scanAt(Math.min), lastScanAt: scanAt(Math.max), items };
    },
  };
}
