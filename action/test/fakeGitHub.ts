import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

interface Comment {
  id: number;
  body: string;
  user: { login: string } | null;
}

/** The few parts of GitHub's API the check uses, for one repository with pull request 7. */
export async function startFakeGitHub() {
  const github = {
    url: '',
    comments: [] as Comment[],
    /** Pull requests that contain the commit asked for. */
    pulls: [{ number: 7, state: 'open', head: { sha: SHA } }],
    /** Method, path and token of every request. */
    requests: [] as string[],
    /** Answers every request whose method is listed with this status. */
    refuse: {} as Record<string, number>,
    add: (body: string, login = 'github-actions[bot]') =>
      github.comments.push({ id: github.comments.length + 1, body, user: { login } }),
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const method = req.method ?? '';
      const url = new URL(req.url ?? '', 'http://github.test');
      github.requests.push(`${method} ${url.pathname} ${req.headers.authorization}`);
      const answer = (status: number, json: unknown) =>
        res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(json));

      const refused = github.refuse[method];
      if (refused) return answer(refused, { message: '::error::not allowed' });
      const body = () => (JSON.parse(Buffer.concat(chunks).toString()) as { body: string }).body;
      const repo = '/repos/someone/shop';
      if (method === 'GET' && url.pathname === `${repo}/commits/${SHA}/pulls`) {
        return answer(200, github.pulls);
      }
      if (url.pathname === `${repo}/issues/7/comments`) {
        if (method === 'POST') {
          github.add(body());
          return answer(201, {});
        }
        const size = Number(url.searchParams.get('per_page') ?? 30);
        const start = (Number(url.searchParams.get('page') ?? 1) - 1) * size;
        return answer(200, github.comments.slice(start, start + size));
      }
      const id = Number(/\/issues\/comments\/(\d+)$/.exec(url.pathname)?.[1]);
      const comment = github.comments.find((c) => c.id === id);
      if (method === 'PATCH' && comment) {
        comment.body = body();
        return answer(200, {});
      }
      return answer(404, {});
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  github.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return github;
}

export const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9001122334';
export type FakeGitHub = Awaited<ReturnType<typeof startFakeGitHub>>;
