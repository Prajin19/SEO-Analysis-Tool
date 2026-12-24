import {
  ALGORITHM_UPDATES,
  findGaps,
  judgeHistory,
  type ChangeEvent,
  type Comparison,
  type JudgedChange,
  type PageChange,
  type PageFacts,
  type RankingSnapshot,
} from '@seo/shared';

/**
 * Sample data for the public demo page. The shop, its edits and its positions are invented; the
 * Google updates are real, and the verdicts come from the same `judgeHistory` the API uses.
 *
 * The demo's "today" is fixed. With the real date, its verdicts would change with every Google
 * update added to the list, and "still measuring" would be over a week later.
 */
const DEMO_DAY = '2026-11-05';
export const DEMO_NOW = new Date(`${DEMO_DAY}T12:00:00Z`);

const FIRST_DAY = '2026-08-08';
const DAY_MS = 86_400_000;

/** Only what was known on the demo's day: a later update would give away the future. */
export const DEMO_UPDATES = ALGORITHM_UPDATES.filter(({ start }) => start <= DEMO_DAY);

/** Places added to the typical position on each day, repeated: rankings are never quite still. */
const WOBBLE = [0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0];

/** One check a day. `positions` lists the typical position from a day on, oldest first. */
function dailyChecks(url: string, positions: [day: string, position: number][]): RankingSnapshot[] {
  const snapshots: RankingSnapshot[] = [];
  for (let time = Date.parse(FIRST_DAY); time <= DEMO_NOW.getTime(); time += DAY_MS) {
    const slotStart = new Date(time).toISOString();
    const typical = positions.findLast(([day]) => Date.parse(day) <= time)![1];
    snapshots.push({
      slotStart,
      checkedAt: new Date(time + 2 * 3_600_000).toISOString(),
      position: typical + WOBBLE[snapshots.length % WOBBLE.length]!,
      url,
    });
  }
  return snapshots.reverse(); // newest first, like the API
}

/** An edit found by the daily scan on `day`, so made after the scan of the day before. */
function edit(day: string, ...changes: PageChange[]): ChangeEvent {
  const seenAt = Date.parse(`${day}T01:10:00Z`);
  return {
    since: new Date(seenAt - DAY_MS).toISOString(),
    seenAt: new Date(seenAt).toISOString(),
    changes,
  };
}

interface Sample {
  term: string;
  pageUrl: string;
  positions: [day: string, position: number][];
  events: ChangeEvent[];
}

const SAMPLES: Sample[] = [
  {
    term: 'running shoes',
    pageUrl: 'https://shop.example/running-shoes',
    positions: [
      [FIRST_DAY, 8],
      ['2026-09-07', 5],
    ],
    events: [
      edit(
        '2026-09-05',
        { field: 'title', from: 'Shoes', to: 'Running shoes for beginners' },
        { field: 'brokenLinks', from: '2', to: '0' },
      ),
      edit('2026-11-01', {
        field: 'mainHeading',
        from: 'Welcome',
        to: 'Find your first running shoes',
      }),
    ],
  },
  {
    term: 'shoe sale',
    pageUrl: 'https://shop.example/sale',
    positions: [
      [FIRST_DAY, 4],
      ['2026-10-19', 7],
    ],
    events: [
      edit('2026-09-28', { field: 'missingAlt', from: '12', to: '0' }),
      edit('2026-10-17', {
        field: 'title',
        from: 'Shoe sale: up to 50% off running and trail shoes',
        to: 'Deals',
      }),
    ],
  },
  {
    term: 'how to clean running shoes',
    pageUrl: 'https://shop.example/guides/cleaning',
    positions: [[FIRST_DAY, 6]],
    events: [
      edit('2026-09-04', {
        field: 'metaDescription',
        from: null,
        to: 'Clean running shoes in five steps, without a washing machine.',
      }),
    ],
  },
];

export interface DemoKeyword {
  term: string;
  pageUrl: string;
  snapshots: RankingSnapshot[];
  /** Oldest first. */
  changes: JudgedChange[];
}

const samples = SAMPLES.map((sample) => ({
  ...sample,
  snapshots: dailyChecks(sample.pageUrl, sample.positions),
}));

export const demoKeywords: DemoKeyword[] = samples.map((sample) => ({
  term: sample.term,
  pageUrl: sample.pageUrl,
  snapshots: sample.snapshots,
  changes: judgeHistory({
    events: sample.events,
    checks: sample.snapshots,
    others: samples
      .filter((other) => other !== sample)
      .map(({ term, snapshots }) => ({ term, checks: snapshots })),
    now: DEMO_NOW,
    updates: DEMO_UPDATES,
    updatesCheckedOn: DEMO_DAY,
  }),
}));

/** The day before the main heading of the first page was changed: this is what led to it. */
const COMPARED_DAY = '2026-10-31';

const yourFacts: PageFacts = {
  keywordInTitle: true,
  keywordInHeading: false,
  keywordInDescription: true,
  keywordInText: true,
  structuredData: ['Product'],
  words: 640,
};
const firstFacts: PageFacts = {
  ...yourFacts,
  keywordInHeading: true,
  structuredData: ['Article', 'FAQPage'],
  words: 2150,
};
const thirdFacts: PageFacts = { ...yourFacts, keywordInHeading: true, words: 480 };

/** "Why are they above me?" for the first keyword. The gaps come from the API's own rules. */
export const demoComparison: { term: string; comparison: Comparison } = (() => {
  const { term, pageUrl, snapshots } = demoKeywords[0]!;
  const { checkedAt, position } = snapshots.find((s) => s.checkedAt.startsWith(COMPARED_DAY))!;
  return {
    term,
    comparison: {
      comparedAt: `${COMPARED_DAY}T12:00:00.000Z`,
      rankedAt: checkedAt,
      yours: {
        position,
        url: pageUrl,
        facts: yourFacts,
        unreadable: null,
        texts: { title: 'Running shoes for beginners', heading: 'Welcome' },
      },
      others: [
        {
          position: 1,
          url: 'https://magazine.example/best-running-shoes',
          facts: firstFacts,
          unreadable: null,
        },
        {
          position: 2,
          url: 'https://bigstore.example/running',
          facts: null,
          unreadable: 'not-allowed',
        },
        {
          position: 3,
          url: 'https://runners.example/shoes',
          facts: thirdFacts,
          unreadable: null,
        },
      ],
      gaps: findGaps(yourFacts, [firstFacts, thirdFacts]),
    },
  };
})();
