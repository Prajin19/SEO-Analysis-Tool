import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { beforeAll, describe, expect, it } from 'vitest';

/**
 * Guards the SSRF lint rule itself: scanner and script code must not make network requests
 * except through safeHttp. Uses ESLint's API with the real repository config.
 */
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const eslint = new ESLint({ cwd: repoRoot });

async function ruleIds(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? []).map((m) => m.ruleId ?? 'parse-error');
}

describe('ESLint network restriction', () => {
  // The first lint call loads the config and the TypeScript parser, which can take several
  // seconds while many test files run in parallel. Do it once up front, with a generous
  // time limit, so each test below measures only the rule check itself.
  beforeAll(async () => {
    await ruleIds('export {};', 'server/src/scanner/warm-up.ts');
  }, 60_000);

  it.each([
    ["import { request } from 'undici';\nexport const r = request;", 'no-restricted-imports'],
    ["import http from 'node:http';\nexport const h = http;", 'no-restricted-imports'],
    ["import https from 'https';\nexport const h = https;", 'no-restricted-imports'],
    ['export const f = fetch;', 'no-restricted-globals'],
  ])('rejects direct network access in scanner code: %j', async (code, rule) => {
    expect(await ruleIds(code, 'server/src/scanner/example.ts')).toContain(rule);
  });

  it('applies to CLI scripts too', async () => {
    expect(await ruleIds('export const f = fetch;', 'server/scripts/example.ts')).toContain(
      'no-restricted-globals',
    );
  });

  it('applies to the GitHub Action too', async () => {
    expect(await ruleIds('export const f = fetch;', 'action/src/example.ts')).toContain(
      'no-restricted-globals',
    );
  });

  it('allows safeHttp itself to use undici', async () => {
    const ids = await ruleIds(
      "import { request } from 'undici';\nexport const r = request;",
      'server/src/net/safeHttp.ts',
    );
    expect(ids).not.toContain('no-restricted-imports');
  });
});
