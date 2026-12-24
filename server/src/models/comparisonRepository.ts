import type { ComparedPage, OwnPage } from '@seo/shared';
import type { Db, ObjectId } from 'mongodb';
import { COMPARISONS_COLLECTION } from '../db/mongo.js';
import type { Owner } from './scanRepository.js';

/**
 * The only code that touches the `comparisons` collection: the latest comparison per keyword.
 * The keyword's id is the document's id, so there can only be one, and no extra index is needed.
 * The gaps aren't stored: they are worked out when read, so a changed rule applies at once.
 */
export interface ComparisonDocument {
  /** The keyword's id. */
  _id: ObjectId;
  userId: ObjectId;
  comparedAt: Date;
  /** When the ranking it is based on was checked. */
  rankedAt: Date;
  yours: OwnPage;
  others: ComparedPage[];
}

export interface ComparisonRepository {
  /** Replaces the keyword's previous comparison. */
  save(comparison: ComparisonDocument): Promise<void>;
  find(owner: Owner, keywordId: ObjectId): Promise<ComparisonDocument | null>;
}

export function createComparisonRepository(db: Db): ComparisonRepository {
  const comparisons = db.collection<ComparisonDocument>(COMPARISONS_COLLECTION);
  return {
    async save(comparison) {
      const { _id, userId } = comparison;
      await comparisons.replaceOne({ _id, userId }, comparison, { upsert: true });
    },
    find: (owner, keywordId) => comparisons.findOne({ _id: keywordId, userId: owner.userId }),
  };
}
