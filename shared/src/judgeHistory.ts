import type { AlgorithmUpdate } from './algorithmUpdates.js';
import type { JudgedChange } from './api.js';
import type { ChangeEvent } from './changes.js';
import { comparePositions, judgeChange, type RankCheck } from './verdict.js';

export interface PageHistoryInput {
  /** Every known change to the page. All of them count as possible disturbances of each other. */
  events: ChangeEvent[];
  /** The checks of the keyword that watches the page. */
  checks: RankCheck[];
  /** The owner's keywords that don't watch this page, as context. */
  others: { term: string; checks: RankCheck[] }[];
  now: Date;
  updates?: readonly AlgorithmUpdate[];
  updatesCheckedOn?: string;
}

/**
 * Every change to a page with its verdict and how other keywords moved meanwhile, in the order of
 * `events`. The API and the public demo page both use this, so the demo can't show an answer the
 * app wouldn't give.
 */
export function judgeHistory({ events, others, ...input }: PageHistoryInput): JudgedChange[] {
  return events.map((event) => {
    const verdict = judgeChange({
      ...input,
      change: event,
      otherChanges: events.filter((other) => other !== event),
    });
    const otherKeywords =
      'compared' in verdict
        ? others.flatMap(({ term, checks }) => {
            const moved = comparePositions(checks, verdict.compared);
            return moved ? [{ term, ...moved }] : [];
          })
        : [];
    return { ...event, verdict, otherKeywords };
  });
}
