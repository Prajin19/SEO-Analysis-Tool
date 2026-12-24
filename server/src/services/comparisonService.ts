import { findGaps, type ComparisonObstacle, type PageFacts, type PageGap } from '@seo/shared';
import type { ObjectId } from 'mongodb';
import { AppError } from '../lib/errors.js';
import type { ComparisonDocument, ComparisonRepository } from '../models/comparisonRepository.js';
import type { KeywordDocument, KeywordRepository } from '../models/keywordRepository.js';
import type {
  RankedPage,
  RankingRepository,
  RankingSnapshotDocument,
} from '../models/rankingRepository.js';
import type { Owner } from '../models/scanRepository.js';
import type { SafeHttpClient } from '../net/safeHttp.js';
import { siteHost } from '../scanner/context.js';
import { readOtherPage, readOwnPage } from '../scanner/readPage.js';

/**
 * "Why are they above me?": reads the user's page and the best pages above it, and lists what most
 * of those have that the user's page lacks. The rules live in `@seo/shared` (comparison.ts).
 *
 * It runs inside the request, when the user asks for it, instead of in a daily job: other people's
 * sites are only visited when someone wants the answer. There are at most four pages, read at the
 * same time and each with its own time limit, so the request stays short.
 */

const PAGES_TO_COMPARE = 3;

export interface ComparisonResult {
  /** Why a new comparison can't be made now; null when it can. */
  obstacle: ComparisonObstacle | null;
  /** The latest comparison, if there is one. */
  comparison: (ComparisonDocument & { gaps: PageGap[] }) | null;
}

export interface ComparisonService {
  /** @throws AppError NOT_FOUND if the keyword isn't the owner's */
  getComparison(owner: Owner, keywordId: ObjectId): Promise<ComparisonResult>;
  /** @throws AppError NOT_FOUND, or COMPARISON_NOT_POSSIBLE with the obstacle */
  compare(owner: Owner, keywordId: ObjectId): Promise<ComparisonResult>;
}

export interface ComparisonServiceDeps {
  keywords: KeywordRepository;
  rankings: RankingRepository;
  comparisons: ComparisonRepository;
  http: SafeHttpClient;
  now?: () => Date;
}

/** What a comparison needs, or why there can't be one. */
type Basis =
  | { obstacle: ComparisonObstacle }
  | { obstacle: null; url: string; snapshot: RankingSnapshotDocument; above: RankedPage[] };

function basisOf(keyword: KeywordDocument, snapshot: RankingSnapshotDocument | null): Basis {
  // Checks stored before the pages above were kept can't be used either.
  if (!snapshot?.pagesAbove) return { obstacle: 'not-checked' };
  if (snapshot.position === 1) return { obstacle: 'at-the-top' };
  if (snapshot.pagesAbove.length === 0) return { obstacle: 'nothing-found' };
  // The page Google shows; a site outside the top 10 has none, so its watched page is used.
  const url = snapshot.url ?? keyword.pageUrl;
  if (!url) return { obstacle: 'no-page' };
  return { obstacle: null, url, snapshot, above: topSites(snapshot.pagesAbove) };
}

/** The best page of each site: a site that ranks twice would otherwise count as two. */
function topSites(pages: RankedPage[]): RankedPage[] {
  const bestPerSite = new Map<string, RankedPage>();
  for (const page of pages) {
    const site = siteHost(new URL(page.url));
    if (!bestPerSite.has(site)) bestPerSite.set(site, page);
  }
  return [...bestPerSite.values()].slice(0, PAGES_TO_COMPARE);
}

function withGaps(comparison: ComparisonDocument): ComparisonResult['comparison'] {
  const read = comparison.others
    .map(({ facts }) => facts)
    .filter((facts): facts is PageFacts => facts !== null);
  const yours = comparison.yours.facts;
  return { ...comparison, gaps: yours ? findGaps(yours, read) : [] };
}

export function createComparisonService({
  keywords,
  rankings,
  comparisons,
  http,
  now = () => new Date(),
}: ComparisonServiceDeps): ComparisonService {
  async function load(owner: Owner, keywordId: ObjectId) {
    const keyword = await keywords.findByOwner(owner, keywordId);
    if (!keyword) throw new AppError('NOT_FOUND', 'Keyword not found');
    return { keyword, basis: basisOf(keyword, await rankings.findLatest(owner, keywordId)) };
  }

  return {
    async getComparison(owner, keywordId) {
      const { basis } = await load(owner, keywordId);
      const stored = await comparisons.find(owner, keywordId);
      return { obstacle: basis.obstacle, comparison: stored && withGaps(stored) };
    },

    async compare(owner, keywordId) {
      const { keyword, basis } = await load(owner, keywordId);
      if (basis.obstacle !== null) {
        throw new AppError('COMPARISON_NOT_POSSIBLE', 'There is nothing to compare yet', {
          obstacle: basis.obstacle,
        });
      }
      const { url, snapshot, above } = basis;
      const [yours, ...others] = await Promise.all([
        readOwnPage(http, url, keyword.term),
        ...above.map((page) => readOtherPage(http, page.url, keyword.term)),
      ]);
      const comparison: ComparisonDocument = {
        _id: keywordId,
        userId: owner.userId,
        comparedAt: now(),
        rankedAt: snapshot.checkedAt,
        yours: { position: snapshot.position, url, ...yours },
        others: above.map((page, i) => ({ ...page, ...others[i]! })),
      };
      await comparisons.save(comparison);
      return { obstacle: null, comparison: withGaps(comparison) };
    },
  };
}
