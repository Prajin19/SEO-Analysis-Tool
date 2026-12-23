import type { ScanError } from '@seo/shared';
import type { ScanRepository } from '../models/scanRepository.js';

/**
 * Interrupted-scan cleanup for the CURRENT single-process setup (Milestone 3).
 *
 * Scans run synchronously inside the API process. If that process stops mid-scan (crash,
 * restart, deploy), the scan can never finish, and it would stay `running` forever. So at
 * startup, **before the server accepts requests**, every scan still marked `running` is
 * marked `failed` with code INTERRUPTED. Completed and failed scans are not touched.
 *
 * Without a cutoff, this is only correct while exactly one process runs scans and it calls this before
 * starting new ones. With a job queue (Milestone 5), a running scan may be in progress in
 * another worker. This module is then replaced by the queue's job recovery: delete this
 * file and its single call in `index.ts`.
 */
export const INTERRUPTED_SCAN_ERROR: ScanError = {
  code: 'INTERRUPTED',
  message: 'The server stopped before this scan finished',
};

/**
 * Marks interrupted (`running`) scans as failed. Returns how many were marked. Where several
 * processes can scan at once (Vercel), pass `startedBefore`: only scans too old to still be
 * running are marked, so one process never fails a scan another is working on.
 */
export function markInterruptedScans(
  repo: Pick<ScanRepository, 'failAllRunningScans'>,
  startedBefore?: Date,
): Promise<number> {
  return repo.failAllRunningScans(INTERRUPTED_SCAN_ERROR, startedBefore);
}
