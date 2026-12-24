import {
  checkNewPage,
  diffScans,
  isMissing,
  siteHost,
  type ScanDiff,
  type ScanResult,
} from '@seo/shared';
import { findAppError } from '../../server/src/lib/errors.js';
import { isLoopbackAddress, isPublicAddress } from '../../server/src/net/ipPolicy.js';
import {
  createSafeHttp,
  DEFAULT_ALLOWED_PORTS,
  type SafeHttpClient,
} from '../../server/src/net/safeHttp.js';
import { runScan } from '../../server/src/scanner/runScan.js';
import type { Settings } from './settings.js';

type PageResult =
  | ScanDiff
  /** The preview led to a page the live site doesn't lead to: often a login page. */
  | { kind: 'other-page'; address: string }
  | { kind: 'unreadable'; side: 'live' | 'preview'; code: string };

/** What the check found out about one page. */
export type PageCheck = { page: string } & PageResult;

type Scan =
  | { kind: 'scanned'; result: ScanResult }
  /** An error answer that isn't an HTML page, such as a plain-text 404. */
  | { kind: 'error-answer'; status: number }
  | { kind: 'unreadable'; code: string };

/** Compares every page of the preview with the live one, one page after the other. */
export async function checkPages(settings: Settings): Promise<PageCheck[]> {
  const client = createClient(settings);
  try {
    const checks: PageCheck[] = [];
    for (const page of settings.pages) {
      checks.push({ page, ...(await checkPage(client, settings, page)) });
    }
    return checks;
  } finally {
    await client.close();
  }
}

async function checkPage(
  client: SafeHttpClient,
  { liveUrl, previewUrl }: Settings,
  page: string,
): Promise<PageResult> {
  const [live, preview] = await Promise.all([
    scan(client, liveUrl + page),
    scan(client, previewUrl + page),
  ]);
  if (preview.kind === 'unreadable') return { ...preview, side: 'preview' };
  if (preview.kind === 'error-answer') return { kind: 'page-fails', status: preview.status };
  if (live.kind === 'unreadable') return { ...live, side: 'live' };

  const liveStatus = live.kind === 'scanned' ? live.result.fetchPerf.status : live.status;
  const expected = live.kind === 'scanned' && liveStatus < 400 ? live.result.url : liveUrl + page;
  const { url } = preview.result;
  if (preview.result.fetchPerf.status < 400 && !samePlace(url, previewUrl, expected)) {
    return { kind: 'other-page', address: url };
  }
  if (live.kind === 'scanned') return diffScans(live.result, preview.result);
  return isMissing(live.status)
    ? checkNewPage(liveUrl, preview.result)
    : { kind: 'live-fails', status: live.status };
}

async function scan(client: SafeHttpClient, url: string): Promise<Scan> {
  try {
    return { kind: 'scanned', result: await runScan(client, url) };
  } catch (err) {
    const error = findAppError(err);
    if (!error) throw err; // a bug in the check, not a problem with the page
    const status = error.details?.status;
    return typeof status === 'number' && status >= 400
      ? { kind: 'error-answer', status }
      : { kind: 'unreadable', code: error.code };
  }
}

/** Whether `url` is on the site and at the same path as `expected`. */
function samePlace(url: string, site: string, expected: string): boolean {
  const path = (address: string) => new URL(address).pathname.replace(/\/+$/, '');
  return siteHost(url) === siteHost(site) && path(url) === path(expected);
}

function createClient({ previewUrl, liveUrl, allowLocal, bypassSecret }: Settings): SafeHttpClient {
  const ports = [previewUrl, liveUrl].flatMap((url) => Number(new URL(url).port) || []);
  return createSafeHttp({
    allowedPorts: [...DEFAULT_ALLOWED_PORTS, ...ports],
    // This machine only, never the rest of its network.
    isAllowedAddress: (ip) => isPublicAddress(ip) || (allowLocal && isLoopbackAddress(ip)),
    // Decided for every request, redirects included, so the password can't leave the preview.
    headersFor: (url) =>
      bypassSecret && url.origin === previewUrl
        ? { 'x-vercel-protection-bypass': bypassSecret }
        : undefined,
  });
}
