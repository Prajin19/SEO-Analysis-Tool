import { useEffect } from 'react';

/** Sets the browser tab title, so each page is identifiable (also for screen readers). */
export function useDocumentTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} · SEO Analyzer`;
  }, [title]);
}
