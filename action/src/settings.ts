import { z } from 'zod';
import { AppError } from '../../server/src/lib/errors.js';

/** More pages would make every pull request wait: a page can take most of a minute. */
export const MAX_PAGES = 5;

export interface Settings {
  /** Site addresses without a path or a trailing slash. */
  previewUrl: string;
  liveUrl: string;
  /** Paths, each starting with "/". */
  pages: string[];
  /** Whether sites on the machine that runs the check may be scanned. */
  allowLocal: boolean;
  /** Vercel's password for protected previews. Only ever sent to the preview itself. */
  bypassSecret?: string;
  /** Lets the check comment on the pull request. */
  githubToken?: string;
  /** Whether problems make the check fail, instead of only being listed. */
  failOnNewProblems: boolean;
}

const siteAddress = z.string('is missing').transform((value, ctx) => {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) {
    ctx.addIssue('must be a full address, like https://example.com');
    return z.NEVER;
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    ctx.addIssue('must not have a path: list paths under "pages" instead');
    return z.NEVER;
  }
  return url.origin;
});

/** A path that can't lead to another site, as "//evil.com" and "/\evil.com" would. */
const isPath = (page: string) =>
  page.startsWith('/') &&
  URL.canParse(page, 'https://site.test') &&
  new URL(page, 'https://site.test').origin === 'https://site.test';

const pages = z
  .string()
  .default('/')
  .transform((value) => [...new Set(value.split('\n').map((line) => line.trim()))].filter(Boolean))
  .refine((list) => list.length <= MAX_PAGES, `can list at most ${MAX_PAGES} pages`)
  .refine((list) => list.every(isPath), 'must be paths that start with "/", one per line');

const onOff = z
  .enum(['true', 'false'], 'must be true or false')
  .default('false')
  .transform((value) => value === 'true');

const InputsSchema = z.object({
  'preview-url': siteAddress,
  'live-url': siteAddress,
  pages,
  'allow-local': onOff,
  'vercel-bypass-secret': z.string().optional(),
  'github-token': z.string().optional(),
  'fail-on-new-problems': onOff,
});

/** Every input of `action.yml`. */
export const INPUT_NAMES = Object.keys(InputsSchema.shape);

/** Reads the action's inputs, which GitHub passes as `INPUT_…` environment variables. */
export function readSettings(env: Readonly<Record<string, string | undefined>>): Settings {
  const inputs = Object.fromEntries(
    INPUT_NAMES.map((name) => [name, env[`INPUT_${name.toUpperCase()}`]?.trim() || undefined]),
  );
  const parsed = InputsSchema.safeParse(inputs);
  if (!parsed.success) {
    // Only names and rules, never the values: one of them may be a secret.
    const problems = parsed.error.issues.map(({ path, message }) => `${path.join('.')} ${message}`);
    throw new AppError('BAD_SETTINGS', `Check the settings: ${problems.join('; ')}`);
  }
  const { data } = parsed;
  const bypassSecret = data['vercel-bypass-secret'];
  if (bypassSecret && !data['preview-url'].startsWith('https:')) {
    throw new AppError(
      'BAD_SETTINGS',
      'Check the settings: preview-url must start with https:// when vercel-bypass-secret is set',
    );
  }
  return {
    previewUrl: data['preview-url'],
    liveUrl: data['live-url'],
    pages: data.pages,
    allowLocal: data['allow-local'],
    ...(bypassSecret ? { bypassSecret } : {}),
    ...(data['github-token'] ? { githubToken: data['github-token'] } : {}),
    failOnNewProblems: data['fail-on-new-problems'],
  };
}
