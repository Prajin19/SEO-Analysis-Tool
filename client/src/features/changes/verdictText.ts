import {
  UPDATES_CHECKED_ON,
  VERDICT_RULES,
  type CantTellReason,
  type JudgedChange,
  type PageChangeField,
} from '@seo/shared';
import { formatDay } from '../../lib/format';

/**
 * Changes and verdicts in words. The wording never says that a change caused a movement: the app
 * only knows what happened after it.
 */

export const FIELD_LABELS: Record<PageChangeField, string> = {
  address: 'Page address',
  title: 'Title',
  metaDescription: 'Meta description',
  mainHeading: 'Main heading',
  headingOutline: 'Heading outline',
  canonical: 'Canonical link',
  robots: 'Indexing',
  language: 'Language',
  viewport: 'Mobile viewport',
  missingAlt: 'Images without alt text',
  brokenLinks: 'Broken links',
};

const REASONS: Record<CantTellReason, string> = {
  'change-date-unclear': 'The scans around this change are too far apart to know when it was made.',
  'other-change': 'The page changed again too close to this change to tell them apart.',
  'google-update': 'Google was rolling out a ranking update around the same days.',
  'updates-not-checked': `Our list of Google updates doesn’t cover these days yet. It was last checked on ${formatDay(UPDATES_CHECKED_ON)}.`,
  'too-few-checks': `Too few days with a ranking check before or after it: ${VERDICT_RULES.minDays} are needed on each side.`,
  'not-in-top-10':
    'The page’s site wasn’t in the top 10 before or after, so its position isn’t known.',
};

type Position = number | null;

const place = (position: Position) => (position === null ? 'below the top 10' : String(position));

/** "went from 8 to 5" or "stayed at 8". */
export function describeMove(before: Position, after: Position): string {
  return before === after
    ? `stayed ${before === null ? '' : 'at '}${place(after)}`
    : `went from ${place(before)} to ${place(after)}`;
}

export interface VerdictText {
  label: string;
  tone: 'pass' | 'fail' | 'warn' | 'neutral';
  detail: string;
}

const DAY_MS = 86_400_000;

export function describeVerdict(
  { seenAt, verdict }: Pick<JudgedChange, 'seenAt' | 'verdict'>,
  now: Date = new Date(),
): VerdictText {
  if (verdict.kind === 'cant-tell') {
    return { label: 'Can’t tell', tone: 'warn', detail: REASONS[verdict.reason] };
  }
  if (verdict.kind === 'measuring') {
    const { days, daysNeeded } = verdict;
    const settled = Date.parse(seenAt) + VERDICT_RULES.settlingDays * DAY_MS;
    const wait = Math.max(0, settled - now.getTime()) / DAY_MS;
    const left = Math.ceil(wait + daysNeeded - days);
    return {
      label: 'Still measuring',
      tone: 'neutral',
      detail: `${days} of ${daysNeeded} days checked. First answer in about ${left} day${left === 1 ? '' : 's'}.`,
    };
  }

  const { kind, before, after, final } = verdict;
  const sentences = [`The typical position ${describeMove(before, after)}.`];
  if (kind === 'no-clear-change' && before !== after) {
    sentences.push('That is within the normal ups and downs of this keyword.');
  }
  if (!final) sentences.push('This can still change: more days are being added.');
  const detail = sentences.join(' ');
  switch (kind) {
    case 'improved':
      return { label: 'Improved after the change', tone: 'pass', detail };
    case 'worsened':
      return { label: 'Got worse after the change', tone: 'fail', detail };
    case 'no-clear-change':
      return { label: 'No clear change', tone: 'neutral', detail };
  }
}
