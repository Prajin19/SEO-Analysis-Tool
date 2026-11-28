/**
 * Command-line scan: `npm run scan -w server -- https://example.com`
 *
 * Prints the schema-validated ScanResult as JSON on stdout (exit code 0). On failure it
 * prints a one-line error with its code on stderr and exits non-zero:
 *   1 = the scan failed (blocked URL, timeout, not HTML, …)
 *   2 = wrong usage (not exactly one URL argument)
 *
 * The strict production SSRF policy applies: public http(s) addresses on ports 80/443 only.
 */
import { findAppError } from '../src/lib/errors.js';
import { describeError } from '../src/lib/redact.js';
import { createSafeHttp } from '../src/net/safeHttp.js';
import { runScan } from '../src/scanner/runScan.js';

const USAGE = 'Usage: npm run scan -w server -- <url>   (e.g. https://example.com)';

async function main(args: readonly string[]): Promise<number> {
  const [url, ...extra] = args;
  if (url === undefined || extra.length > 0) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }

  const client = createSafeHttp();
  try {
    const result = await runScan(client, url);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  } catch (err) {
    const appError = findAppError(err);
    if (appError) {
      const details = appError.details ? ` ${JSON.stringify(appError.details)}` : '';
      process.stderr.write(`Scan failed [${appError.code}]: ${appError.message}${details}\n`);
    } else {
      process.stderr.write(`Scan failed [UNEXPECTED]: ${describeError(err)}\n`);
    }
    return 1;
  } finally {
    // Always release pooled connections, so the process can exit promptly.
    await client.close();
  }
}

// Set the exit code instead of calling process.exit(), so stdout is fully flushed first.
main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    process.stderr.write(`Scan failed [UNEXPECTED]: ${describeError(err)}\n`);
    process.exitCode = 1;
  },
);
