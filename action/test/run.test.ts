import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { run } from '../src/run.js';
import { startFakeGitHub } from './fakeGitHub.js';
import { html, startSites, type Sites } from './sites.js';

describe('run', () => {
  let sites: Sites;
  let folder: string;
  beforeAll(async () => {
    sites = await startSites({ '/': html() }, { '/': html({ body: '<a href="/x::y">x</a>' }) });
    folder = await mkdtemp(join(tmpdir(), 'seo-action-'));
  });
  afterAll(async () => {
    await sites.close();
    await rm(folder, { recursive: true });
  });

  async function start(inputs: Record<string, string>) {
    const file = join(folder, 'summary.md');
    const lines: string[] = [];
    const code = await run(
      {
        GITHUB_STEP_SUMMARY: file,
        'INPUT_PREVIEW-URL': sites.previewUrl,
        'INPUT_LIVE-URL': sites.liveUrl,
        'INPUT_ALLOW-LOCAL': 'true',
        ...inputs,
      },
      (line) => lines.push(line),
    );
    return { code, lines, summary: await readFile(file, 'utf8').catch(() => '') };
  }

  it('writes the run’s summary page and only warns by default', async () => {
    const { code, lines, summary } = await start({});
    expect(code).toBe(0);
    expect(summary).toContain('The page has no H1 heading.');
    // GitHub obeys printed lines that start with "::", so nothing from a page is printed.
    expect(lines).toEqual(['SEO check: 2 new problems', expect.stringMatching(/^No comment: /)]);
  });

  it('comments on the pull request, and a refused comment doesn’t fail the check', async () => {
    const github = await startFakeGitHub();
    const event = join(folder, 'event.json');
    await writeFile(event, JSON.stringify({ pull_request: { number: 7, head: {} } }));
    const inputs = {
      'INPUT_GITHUB-TOKEN': 'token-1',
      GITHUB_API_URL: github.url,
      GITHUB_REPOSITORY: 'someone/shop',
      GITHUB_EVENT_PATH: event,
    };
    const first = await start(inputs);
    expect(first.lines).toContain('Posted a comment on the pull request.');
    expect(github.comments[0]!.body).toContain('The page has no H1 heading.');

    github.refuse = { PATCH: 403 };
    const second = await start(inputs);
    await github.close();
    expect(second.code).toBe(0);
    expect(second.lines[1]).toMatch(/^No comment: /);
  });

  it('fails when asked to', async () => {
    expect((await start({ 'INPUT_FAIL-ON-NEW-PROBLEMS': 'true' })).code).toBe(1);
  });

  it('fails on a wrong setting and says which', async () => {
    const { code, lines } = await start({ 'INPUT_LIVE-URL': '' });
    expect(code).toBe(1);
    expect(lines.join()).toMatch(/live-url/);
  });
});
