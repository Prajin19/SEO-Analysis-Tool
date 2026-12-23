import type { ScanError, UnverifiedReason } from '@seo/shared';

/**
 * Plain-language explanations for a failed scan's `scanError.code`. Unknown codes fall back to
 * the server's own message, so a new server code never shows up as a raw identifier only.
 */
const SCAN_ERRORS: Record<string, string> = {
  BLOCKED_URL:
    'This URL can’t be scanned: only public http(s) addresses on ports 80 and 443 are allowed.',
  BLOCKED_ADDRESS:
    'This address points to a private or internal network, which the scanner is not allowed to reach.',
  BLOCKED_REDIRECT:
    'The page redirected to a private or internal address, which the scanner is not allowed to follow.',
  TOO_MANY_REDIRECTS: 'The page redirected too many times (more than 5).',
  TIMEOUT: 'The site took too long to respond.',
  BODY_TOO_LARGE: 'The page is too large to analyze (over 2 MB).',
  NETWORK_ERROR:
    'The site couldn’t be reached (the domain may not exist, or the connection failed).',
  NOT_HTML: 'The address didn’t return an HTML page (it may be an image, PDF or other file).',
  INTERRUPTED: 'The scan was interrupted because the server restarted. Please run it again.',
  INTERNAL_ERROR: 'Something went wrong on our side while scanning. Please try again.',
};

export function describeScanError(error: ScanError): string {
  return SCAN_ERRORS[error.code] ?? error.message;
}

export function describeUnverified(reason: UnverifiedReason, status: number | null): string {
  switch (reason) {
    case 'HTTP_STATUS':
      return status === null ? 'Unexpected response' : `Responded with HTTP ${status}`;
    case 'TIMEOUT':
      return 'Timed out';
    case 'NETWORK_ERROR':
      return 'Couldn’t connect';
    case 'BLOCKED':
      return 'Points to a non-public address';
    case 'TOO_MANY_REDIRECTS':
      return 'Too many redirects';
  }
}
