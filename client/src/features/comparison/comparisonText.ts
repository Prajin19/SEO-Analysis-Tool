import {
  MIN_PAGES_FOR_GAP,
  type Comparison,
  type ComparisonObstacle,
  type PageGap,
  type UnreadableReason,
} from '@seo/shared';

/**
 * Comparisons in words. The wording never says that a difference is why a page ranks higher: links
 * from other sites and reputation matter too, and the app can't measure them.
 */

export const FEATURE_LABELS: Record<PageGap['feature'], string> = {
  keywordInTitle: 'Keyword in the title',
  keywordInHeading: 'Keyword in the main heading',
  keywordInDescription: 'Keyword in the description',
  keywordInText: 'Keyword in the text',
  structuredData: 'Structured data',
};

export const UNREADABLE: Record<UnreadableReason, string> = {
  'not-allowed': 'its site asks automated visitors to stay away',
  refused: 'its site answered with an error, as many do to automated visitors',
  'not-a-page': 'it isn’t a web page (a PDF, for example)',
  'no-text': 'it has almost no text without JavaScript, which we don’t run',
  unreachable: 'its site didn’t answer in time, or the page is too large',
};

export const OBSTACLES: Record<ComparisonObstacle, string> = {
  'not-checked':
    'The pages above yours are saved with every daily check. You can compare them after the next daily check.',
  'at-the-top': 'You are at position 1, so nothing is above you.',
  'nothing-found': 'The latest check found no pages to compare with yours.',
  'no-page':
    'Your site isn’t in the top 10 yet. Choose a watched page below to compare it with the top pages.',
};

/** What the user's page has instead. */
export function describeYours(feature: PageGap['feature'], { yours, others }: Comparison): string {
  switch (feature) {
    case 'keywordInTitle':
      return yours.texts?.title ? `Yours says “${yours.texts.title}”.` : 'Yours has no title.';
    case 'keywordInHeading':
      return yours.texts?.heading
        ? `Yours says “${yours.texts.heading}”.`
        : 'Yours has no main heading.';
    case 'keywordInDescription':
      return 'Yours doesn’t have all of its words there.';
    case 'keywordInText':
      return 'Yours doesn’t have all of its words.';
    case 'structuredData': {
      const types = new Set(others.flatMap(({ facts }) => facts?.structuredData ?? []));
      return `They use ${[...types].join(', ')}. Yours has none.`;
    }
  }
}

/** Why nothing is listed as missing. */
export function describeNoGaps({ yours, others }: Comparison): string {
  if (yours.unreadable) return `We couldn’t read your page: ${UNREADABLE[yours.unreadable]}.`;
  const read = others.filter(({ facts }) => facts !== null).length;
  if (read >= MIN_PAGES_FOR_GAP) {
    return 'Your page has everything we check that most of them have. What sets them apart is something else.';
  }
  const count =
    others.length === 1 && read === 1
      ? 'There is only 1 page to compare with'
      : `${read === 0 ? 'None' : `Only ${read}`} of the pages above could be read`;
  return `${count}. It takes at least ${MIN_PAGES_FOR_GAP} to tell a pattern from one page’s habit.`;
}
