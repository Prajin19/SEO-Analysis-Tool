import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { postComment } from '../src/comment.js';
import { SHA, startFakeGitHub, type FakeGitHub } from './fakeGitHub.js';

const LIVE = 'https://www.shop.com';
const pullRequest = { pull_request: { number: 7, head: { sha: SHA } } };

describe('postComment', () => {
  let github: FakeGitHub;
  let folder: string;
  beforeEach(async () => {
    github = await startFakeGitHub();
    folder = await mkdtemp(join(tmpdir(), 'seo-comment-'));
  });
  afterEach(async () => {
    await github.close();
    await rm(folder, { recursive: true });
  });

  async function post(
    summary: string,
    { event = pullRequest as unknown, token = 'token-1', liveUrl = LIVE } = {},
  ) {
    const file = join(folder, 'event.json');
    await writeFile(file, JSON.stringify(event));
    const env = {
      GITHUB_API_URL: github.url,
      GITHUB_REPOSITORY: 'someone/shop',
      GITHUB_EVENT_PATH: file,
    };
    return postComment(env, { summary, liveUrl, token });
  }

  it('posts one comment and updates it on the next push', async () => {
    expect(await post('First result')).toBe('Posted a comment on the pull request.');
    expect(await post('Second result')).toBe('Updated the comment on the pull request.');
    expect(github.comments).toHaveLength(1);
    expect(github.comments[0]!.body).toContain('Second result');
    expect(github.comments[0]!.body).toContain('a1b2c3d');
    expect(github.requests.every((request) => request.endsWith('Bearer token-1'))).toBe(true);
  });

  it('never touches someone else’s comment, even with our hidden marker in it', async () => {
    await post('Ours');
    const copied = github.comments[0]!.body;
    github.comments.length = 0;
    github.add(copied, 'mallory');
    github.comments.push({ id: 2, body: copied, user: null }); // a deleted account

    expect(await post('New result')).toBe('Posted a comment on the pull request.');
    expect(github.comments.slice(0, 2).map(({ body }) => body)).toEqual([copied, copied]);
    expect(github.comments[2]!.body).toContain('New result');
  });

  it('leaves the bot’s comments from other tools and other sites alone', async () => {
    github.add('Tests passed');
    await post('Shop');
    await post('Blog', { liveUrl: 'https://blog.shop.com' });
    expect(github.comments).toHaveLength(3);
    expect(github.comments[0]!.body).toBe('Tests passed');
  });

  it('finds its comment in a long discussion', async () => {
    for (let i = 0; i < 130; i++) github.add(`Comment ${i}`, 'someone');
    await post('First');
    await post('Second');
    expect(github.comments).toHaveLength(131);
  });

  it.each([
    ['GitHub’s event', { deployment: { sha: SHA } }],
    ['Vercel’s own event', { client_payload: { environment: 'preview', git: { sha: SHA } } }],
  ])('finds the pull request of a finished deployment by its commit: %s', async (_case, event) => {
    expect(await post('Result', { event })).toBe('Posted a comment on the pull request.');
  });

  it.each([
    ['closed', { number: 7, state: 'closed', head: { sha: SHA } }],
    ['past that commit', { number: 7, state: 'open', head: { sha: 'f'.repeat(40) } }],
  ])('doesn’t comment on a pull request that is %s', async (_case, pull) => {
    github.pulls = [pull];
    const event = { deployment: { sha: SHA } };
    expect(await post('Result', { event })).toMatch(/^No comment: .*pull request/);
    expect(github.comments).toEqual([]);
  });

  it('does nothing without a token or a pull request', async () => {
    expect(await post('Result', { token: '' })).toMatch(/^No comment: .*github-token/);
    expect(await post('Result', { event: { ref: 'refs/heads/main' } })).toMatch(/^No comment: /);
    expect(github.requests).toEqual([]);
  });

  it.each([
    ['POST', 403, /not allowed to comment.*summary page/],
    ['GET', 401, /not allowed to comment.*summary page/],
    ['GET', 500, /GitHub answered with error 500/],
  ])('explains a refused %s (%i) without repeating GitHub’s text', async (method, status, why) => {
    github.refuse = { [method]: status };
    const message = await post('Result');
    expect(message).toMatch(/^No comment: /);
    expect(message).toMatch(why);
    expect(message).not.toContain('::');
  });

  it('survives GitHub being unreachable, and never shows the token', async () => {
    await github.close();
    const message = await post('Result', { token: 'hunter2' });
    expect(message).toMatch(/^No comment: GitHub couldn’t be reached/);
    expect(message).not.toContain('hunter2');
    github = await startFakeGitHub();
  });
});
