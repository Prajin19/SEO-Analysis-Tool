import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bundle } from '../scripts/build.js';
import { INPUT_NAMES } from '../src/settings.js';
import { html, startSites } from './sites.js';

const committed = fileURLToPath(new URL('../dist/', import.meta.url));
const metadata = () => readFile(new URL('../../action.yml', import.meta.url), 'utf8');

/** What other repositories run: GitHub downloads this repository and installs nothing. */
describe('the packaged action', { timeout: 30_000 }, () => {
  let folder: string;
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'seo-package-'));
  });
  afterAll(() => rm(folder, { recursive: true }));

  it('is up to date (if this fails: npm run build -w action)', async () => {
    await bundle(join(folder, 'fresh'));
    for (const name of ['index.js', 'licenses.txt']) {
      const [fresh, kept] = await Promise.all(
        [join(folder, 'fresh', name), join(committed, name)].map((file) => readFile(file, 'utf8')),
      );
      // Not toBe: a failure would print the whole file.
      expect(fresh === kept, `action/dist/${name} matches the source code`).toBe(true);
    }
  });

  it('runs on its own, without node_modules', async () => {
    await copyFile(join(committed, 'index.js'), join(folder, 'index.js'));
    await writeFile(join(folder, 'package.json'), '{ "type": "module" }');
    const sites = await startSites({ '/': html() }, { '/': html({ body: '' }) });
    const summary = join(folder, 'summary.md');
    const printed = await new Promise<string>((resolve, reject) => {
      const env = {
        ...process.env,
        GITHUB_STEP_SUMMARY: summary,
        'INPUT_PREVIEW-URL': sites.previewUrl,
        'INPUT_LIVE-URL': sites.liveUrl,
        'INPUT_ALLOW-LOCAL': 'true',
      };
      execFile(process.execPath, ['index.js'], { cwd: folder, env }, (error, stdout, stderr) =>
        error ? reject(new Error(stderr || error.message)) : resolve(stdout),
      );
    });
    await sites.close();
    expect(printed).toContain('SEO check: 1 new problem');
    expect(await readFile(summary, 'utf8')).toContain('The page has no H1 heading.');
  });

  it('includes the licences of the packages inside it', async () => {
    const licences = await readFile(join(committed, 'licenses.txt'), 'utf8');
    for (const name of ['cheerio', 'undici', 'zod', 'ipaddr.js']) {
      expect(licences).toMatch(new RegExp(`^${name}@\\d`, 'm'));
    }
    expect(licences).toContain('Permission is hereby granted');
  });

  it('has one network library, the one behind safeHttp', async () => {
    const licences = await readFile(join(committed, 'licenses.txt'), 'utf8');
    expect(licences.match(/^undici@/gm)).toHaveLength(1);
  });

  it('is started by action.yml, which offers exactly the settings the code reads', async () => {
    const yaml = await metadata();
    expect(yaml).toContain('using: node24');
    expect(yaml).toContain('main: action/dist/index.js');
    const inputs = /^inputs:\n([\s\S]*?)^\S/m.exec(yaml)![1]!;
    const names = [...inputs.matchAll(/^ {2}([\w-]+):$/gm)].map((match) => match[1]);
    expect(names.sort()).toEqual([...INPUT_NAMES].sort());
  });
});
