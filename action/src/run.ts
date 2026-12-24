import { appendFile } from 'node:fs/promises';
import { findAppError } from '../../server/src/lib/errors.js';
import { checkPages } from './checkPages.js';
import { postComment } from './comment.js';
import { readSettings } from './settings.js';
import { hasNewProblems, renderSummary, summaryTitle } from './summary.js';

/**
 * One run of the check. Returns the exit code: 0, or 1 if a setting is wrong or
 * `fail-on-new-problems` is on and there are some.
 *
 * GitHub obeys printed lines that start with "::", so text from a page must never be printed:
 * it only goes into the summary file and the comment.
 */
export async function run(
  env: Readonly<Record<string, string | undefined>>,
  print: (line: string) => void,
): Promise<number> {
  try {
    const settings = readSettings(env);
    const checks = await checkPages(settings);
    print(summaryTitle(checks));
    const summary = renderSummary(checks);
    if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `${summary}\n`);
    const { liveUrl, githubToken: token } = settings;
    print(await postComment(env, { summary, liveUrl, token }));
    return settings.failOnNewProblems && hasNewProblems(checks) ? 1 : 0;
  } catch (err) {
    const error = findAppError(err);
    if (error?.code !== 'BAD_SETTINGS') throw err;
    print(error.message);
    return 1;
  }
}
