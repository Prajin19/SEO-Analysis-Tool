import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Runs the real CLI in a child process (via tsx), with the strict production policy.
 * These cases need no network: they fail on usage or are blocked before any connection.
 * Each run must also exit on its own, which shows the connection pool is closed.
 * The success path is covered offline by runScan.test.ts, and by a manual run against a
 * real site.
 */
const serverDir = fileURLToPath(new URL('..', import.meta.url));

function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ['--import', 'tsx', 'scripts/scan.ts', ...args],
      { cwd: serverDir, timeout: 30_000 },
      (error, stdout, stderr) => {
        resolve({
          code: error ? (typeof error.code === 'number' ? error.code : -1) : 0,
          stdout,
          stderr,
        });
      },
    );
  });
}

// Each case starts a fresh tsx process that compiles TypeScript from cold. Under a full
// parallel test run that can exceed Vitest's 5 s default, so allow the same 30 s that
// runCli() itself allows.
describe('scan CLI', { timeout: 30_000 }, () => {
  it('prints usage and exits 2 without a URL', async () => {
    const { code, stdout, stderr } = await runCli([]);
    expect(code).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toContain('Usage: npm run scan -w server -- <url>');
  });

  it('exits 2 for more than one argument', async () => {
    expect((await runCli(['https://a.example', 'https://b.example'])).code).toBe(2);
  });

  it.each([
    ['http://127.0.0.1/', 'BLOCKED_ADDRESS'],
    ['http://169.254.169.254/latest/meta-data/', 'BLOCKED_ADDRESS'],
    ['ftp://example.com/', 'BLOCKED_URL'],
    ['example.com', 'BLOCKED_URL'],
  ])('refuses %s with %s, a one-line error and exit code 1', async (url, errorCode) => {
    const { code, stdout, stderr } = await runCli([url]);
    expect(code).toBe(1);
    expect(stdout).toBe('');
    expect(stderr.trim()).toMatch(new RegExp(`^Scan failed \\[${errorCode}\\]: `));
  });
});
