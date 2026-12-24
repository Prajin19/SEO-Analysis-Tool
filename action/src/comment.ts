import { readFile } from 'node:fs/promises';
import { z } from 'zod';

/**
 * Keeps one comment with the result on the pull request: posted once, then updated on every push.
 *
 * This is the only file of the action that calls `fetch` directly: the address comes from GitHub's
 * own runner, never from a page or a setting. Failing to comment never fails the check, since the
 * result is on the run's summary page too. Pull requests from forks get a read-only token, so for
 * them that is the normal case.
 */

/** GitHub's own account for the token every workflow gets. */
const BOT = 'github-actions[bot]';
const PAGE_SIZE = 100;
const TIMEOUT_MS = 10_000;

const Commit = z.string().regex(/^[0-9a-f]{40,64}$/);
const EventSchema = z.object({
  pull_request: z
    .object({ number: z.number().int(), head: z.object({ sha: Commit.optional() }) })
    .optional(),
  // Two ways to hear that a preview is ready: GitHub's `deployment_status` event, and the
  // `repository_dispatch` event that Vercel recommends.
  deployment: z.object({ sha: Commit }).optional(),
  client_payload: z.object({ git: z.object({ sha: Commit }) }).optional(),
});
const PullsSchema = z.array(
  z.object({ number: z.number().int(), state: z.string(), head: z.object({ sha: z.string() }) }),
);
const CommentsSchema = z.array(
  z.object({
    id: z.number().int(),
    body: z.string().nullish(),
    user: z.object({ login: z.string() }).nullable(),
  }),
);

/** Why no comment was posted, in our own words: the text is printed. */
class NoComment extends Error {}

interface Result {
  summary: string;
  liveUrl: string;
  token?: string | undefined;
}

/** Posts or updates the comment, and returns a line that says what happened. */
export async function postComment(
  env: Readonly<Record<string, string | undefined>>,
  { summary, liveUrl, token }: Result,
): Promise<string> {
  try {
    if (!token) throw new NoComment('github-token isn’t set');
    const github = connect(env, token);
    const { number, sha } = await findPullRequest(env, github);

    // Names the site, so that checks of two sites in one repository keep a comment each.
    const marker = `<!-- seo-check ${liveUrl} -->`;
    const commit = sha ? `\n\n<sub>Checked at commit ${sha.slice(0, 7)}.</sub>` : '';
    const body = `${marker}\n${summary}${commit}`;

    const existing = await findComment(github, number, marker);
    if (existing === null) {
      await github('POST', `/issues/${number}/comments`, { body });
      return 'Posted a comment on the pull request.';
    }
    await github('PATCH', `/issues/comments/${existing}`, { body });
    return 'Updated the comment on the pull request.';
  } catch (err) {
    if (err instanceof NoComment) return `No comment: ${err.message}.`;
    throw err;
  }
}

type GitHub = (method: 'GET' | 'POST' | 'PATCH', path: string, body?: object) => Promise<unknown>;

/** A function that calls GitHub's API for this repository. */
function connect(env: Readonly<Record<string, string | undefined>>, token: string): GitHub {
  const repository = env.GITHUB_REPOSITORY;
  if (!repository) throw new NoComment('this isn’t running on GitHub');
  const base = `${env.GITHUB_API_URL || 'https://api.github.com'}/repos/${repository}`;

  return async (method, path, body) => {
    let response: Response;
    let json: unknown;
    try {
      response = await fetch(base + path, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      json = response.ok ? await response.json() : null;
    } catch {
      throw new NoComment('GitHub couldn’t be reached. The result is on the summary page');
    }
    if (response.status === 401 || response.status === 403) {
      throw new NoComment(
        'the token is not allowed to comment, which is normal for a pull request from a fork. ' +
          'The result is on the summary page',
      );
    }
    if (!response.ok) {
      throw new NoComment(
        `GitHub answered with error ${response.status}. The result is on the summary page`,
      );
    }
    return json;
  };
}

/** The pull request that started this run, or the one whose newest commit was just deployed. */
async function findPullRequest(
  env: Readonly<Record<string, string | undefined>>,
  github: GitHub,
): Promise<{ number: number; sha?: string | undefined }> {
  const file = env.GITHUB_EVENT_PATH;
  const event = EventSchema.safeParse(file ? JSON.parse(await readFile(file, 'utf8')) : {});
  const { pull_request: pull, deployment, client_payload: payload } = event.data ?? {};
  if (pull) return { number: pull.number, sha: pull.head.sha };
  const sha = deployment?.sha ?? payload?.git.sha;
  if (!sha) throw new NoComment('this run doesn’t belong to a pull request');

  const pulls = parse(PullsSchema, await github('GET', `/commits/${sha}/pulls`));
  // An older commit's result must not replace that of a newer one.
  const match = pulls.find(({ state, head }) => state === 'open' && head.sha === sha);
  if (!match) throw new NoComment('no open pull request ends with this commit');
  return { number: match.number, sha };
}

/** Our earlier comment. Anyone can copy the marker, so it must also be written by the bot. */
async function findComment(github: GitHub, pull: number, marker: string): Promise<number | null> {
  for (let page = 1; ; page++) {
    const comments = parse(
      CommentsSchema,
      await github('GET', `/issues/${pull}/comments?per_page=${PAGE_SIZE}&page=${page}`),
    );
    const ours = comments.find(
      ({ body, user }) => user?.login === BOT && body?.startsWith(marker) === true,
    );
    if (ours) return ours.id;
    if (comments.length < PAGE_SIZE) return null;
  }
}

function parse<T>(schema: z.ZodType<T>, json: unknown): T {
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new NoComment('GitHub’s answer wasn’t understood');
  return parsed.data;
}
