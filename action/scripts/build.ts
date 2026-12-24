/**
 * Packs the action into one file: `npm run build -w action`.
 *
 * GitHub runs an action straight from its repository without installing anything, so everything
 * it needs must be in `action/dist/`, committed. `test/package.test.ts` fails when that folder no
 * longer matches the source code.
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const actionDir = fileURLToPath(new URL('..', import.meta.url));

export async function bundle(outdir: string): Promise<void> {
  const { metafile } = await build({
    absWorkingDir: actionDir,
    entryPoints: ['src/index.ts'],
    outfile: join(outdir, 'index.js'),
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    // Picks cheerio's browser edition: the same parser, without its own way to download pages,
    // which would bring a second network library that safeHttp doesn't guard.
    conditions: ['browser', 'module'],
    // Some packages inside still use `require`, which ES modules don't have by themselves.
    banner: {
      js: "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);",
    },
    // Not minified, so that anyone can read what they are about to run.
    minify: false,
    metafile: true,
    logLevel: 'warning',
  });
  await mkdir(outdir, { recursive: true });
  await writeFile(join(outdir, 'licenses.txt'), await licences(Object.keys(metafile.inputs)));
}

/** The licence of every package in the bundle: most require it to go along with the code. */
async function licences(files: string[]): Promise<string> {
  const packages = new Set(
    files.flatMap((file) => /^.*node_modules\/(?:@[^/]+\/)?[^/]+/.exec(file)?.[0] ?? []),
  );
  const texts = await Promise.all(
    [...packages].map(async (path) => {
      const folder = join(actionDir, path);
      const { name, version, license } = JSON.parse(
        await readFile(join(folder, 'package.json'), 'utf8'),
      ) as { name: string; version: string; license?: string };
      const file = (await readdir(folder)).sort().find((entry) => /^licen[cs]e/i.test(entry));
      const text = file ? await readFile(join(folder, file), 'utf8') : 'No licence file.';
      return `${name}@${version} (${license ?? 'see below'})\n\n${text.replace(/\r\n/g, '\n').trim()}\n`;
    }),
  );
  return texts.sort().join(`\n${'-'.repeat(80)}\n\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await bundle(join(actionDir, 'dist'));
}
