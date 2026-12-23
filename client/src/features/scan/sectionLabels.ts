import type { ScanCheckSection } from '@seo/shared';

/** Section names, used by the details view, the fix list and the dashboard. */
export const SECTION_LABELS: Record<ScanCheckSection, string> = {
  title: 'Title',
  metaDescription: 'Meta description',
  headings: 'Headings',
  canonical: 'Canonical link',
  images: 'Images and alt text',
  links: 'Links',
  performance: 'Basic page-fetch performance',
  indexing: 'Indexing and document',
};

/** Shorter names where space is tight (chart axis labels). */
export const SECTION_SHORT_LABELS: Record<ScanCheckSection, string> = {
  ...SECTION_LABELS,
  images: 'Images',
  performance: 'Performance',
  indexing: 'Indexing',
};
