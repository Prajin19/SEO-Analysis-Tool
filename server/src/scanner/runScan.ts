import { ScanResultSchema, type ScanResult } from '@seo/shared';
import type { SafeHttpClient } from '../net/safeHttp.js';
import { analyzePage } from './analyzePage.js';
import { fetchPage } from './fetchers/cheerioFetcher.js';
import { checkLinks } from './linkChecker.js';

/**
 * The scan pipeline, with no database: fetch → analyze → check links → validate.
 *
 * 1. `fetchPage` downloads the HTML through the SSRF-guarded client.
 * 2. `analyzePage` (Milestone 1) turns it into deterministic measurements.
 * 3. `checkLinks` checks the extracted link candidates through the same guarded client.
 * 4. The combined result is validated against the shared `ScanResultSchema`.
 *
 * Every user-influenced request goes through `client`, which the caller creates and closes.
 * Fetch failures (blocked URL, timeout, NOT_HTML, …) reject with an `AppError`. Problems with
 * individual links never fail the scan: they're reported inside `linkChecks`.
 * A non-2xx HTML page (e.g. a 404 page) is analyzed like any other; its status is in
 * `fetchPerf.status`. Later milestones wrap this function with status tracking and storage.
 */
export async function runScan(client: SafeHttpClient, url: string): Promise<ScanResult> {
  const page = await fetchPage(client, url);
  const metrics = analyzePage(page);
  const linkChecks = await checkLinks(client, metrics.links.candidates);
  return ScanResultSchema.parse({ ...metrics, linkChecks });
}
