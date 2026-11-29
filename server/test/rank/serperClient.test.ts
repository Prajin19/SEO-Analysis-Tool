import { describe, expect, it, vi } from 'vitest';
import {
  createSerperClient,
  SERPER_RESULTS,
  SERPER_SEARCH_URL,
  SerperError,
} from '../../src/rank/serperClient.js';

const API_KEY = 'test-serper-key-1234567890abcdef';
const REQUEST = { query: 'best running shoes', country: 'us' };

/** A fake fetch that answers every call with `status` and `body`. */
function answer(status: number, body: unknown) {
  return vi.fn<typeof fetch>(
    async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }),
  );
}

async function searchError(fetchImpl: typeof fetch, timeoutMs?: number): Promise<SerperError> {
  const client = createSerperClient({ apiKey: API_KEY, fetch: fetchImpl, timeoutMs });
  const err = await client.search(REQUEST).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(SerperError);
  return err as SerperError;
}

/** Everything about an error that could end up in a log or an API response. */
function everythingIn(err: SerperError): string {
  const cause = err.cause instanceof Error ? `${err.cause.name} ${err.cause.message}` : '';
  return [err.name, err.message, err.stack ?? '', JSON.stringify(err), cause].join('\n');
}

describe('serperClient', () => {
  it('sends one POST with the key header and { q, gl, num }, and returns the organic results', async () => {
    const fetchImpl = answer(200, {
      searchParameters: { q: 'best running shoes' },
      organic: [
        { title: 'Shoes A', link: 'https://a.example/x', position: 1, snippet: '…' },
        { link: 'https://www.example.com/shoes', position: 2 },
      ],
      peopleAlsoAsk: [],
    });
    const client = createSerperClient({ apiKey: API_KEY, fetch: fetchImpl });

    expect(await client.search(REQUEST)).toEqual({
      organic: [
        { position: 1, link: 'https://a.example/x', title: 'Shoes A' },
        { position: 2, link: 'https://www.example.com/shoes', title: null },
      ],
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(SERPER_SEARCH_URL);
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'X-API-KEY': API_KEY, 'Content-Type': 'application/json' });
    expect(JSON.parse(init?.body as string)).toEqual({
      q: 'best running shoes',
      gl: 'us',
      num: SERPER_RESULTS,
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('treats a response without organic results as an empty list', async () => {
    const client = createSerperClient({ apiKey: API_KEY, fetch: answer(200, {}) });
    expect(await client.search(REQUEST)).toEqual({ organic: [] });
  });

  describe('errors that are retried (temporary)', () => {
    it.each([
      [429, 'SERPER_RATE_LIMITED'],
      [408, 'SERPER_UNAVAILABLE'],
      [500, 'SERPER_UNAVAILABLE'],
      [502, 'SERPER_UNAVAILABLE'],
      [503, 'SERPER_UNAVAILABLE'],
    ])('HTTP %i → %s', async (status, code) => {
      const err = await searchError(answer(status, { message: 'oops' }));
      expect(err).toMatchObject({ code, retryable: true, details: { status } });
    });

    it('a timeout → SERPER_TIMEOUT', async () => {
      // Never answers; only the client's own timeout ends the request.
      const hang = vi.fn<typeof fetch>(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
          }),
      );
      const err = await searchError(hang, 50);
      expect(err).toMatchObject({ code: 'SERPER_TIMEOUT', retryable: true });
    });

    it('a network error → SERPER_NETWORK', async () => {
      const fail = vi.fn<typeof fetch>(async () => {
        throw new TypeError('fetch failed');
      });
      const err = await searchError(fail);
      expect(err).toMatchObject({ code: 'SERPER_NETWORK', retryable: true });
      expect(err.cause).toBeInstanceOf(TypeError);
    });
  });

  describe('errors that are not retried', () => {
    it.each([
      [401, { message: 'Unauthorized.' }, 'SERPER_AUTH'],
      [403, { message: 'Unauthorized.' }, 'SERPER_AUTH'],
      [400, { message: 'Not enough credits', statusCode: 400 }, 'SERPER_NO_CREDITS'],
      [402, 'payment required', 'SERPER_NO_CREDITS'],
      [400, { message: 'Query is required' }, 'SERPER_REJECTED'],
      [400, 'not json', 'SERPER_REJECTED'],
      [404, '', 'SERPER_REJECTED'],
    ])('HTTP %i %j → %s', async (status, body, code) => {
      const err = await searchError(answer(status, body));
      expect(err).toMatchObject({ code, retryable: false, details: { status } });
    });

    it.each([
      ['invalid JSON', '<html>gateway</html>'],
      ['organic is not a list', { organic: 'nope' }],
      ['a result without a link', { organic: [{ title: 'x' }] }],
      ['a non-object body', [1, 2, 3]],
    ])('a malformed 200 response (%s) → SERPER_BAD_RESPONSE', async (_label, body) => {
      const err = await searchError(answer(200, body));
      expect(err).toMatchObject({ code: 'SERPER_BAD_RESPONSE', retryable: false });
    });
  });

  it('never puts the API key or response bodies into an error', async () => {
    const echoing = { message: `Not enough credits for key ${API_KEY}` };
    const cases: (() => typeof fetch)[] = [
      () => answer(401, { message: `bad key ${API_KEY}` }),
      () => answer(400, echoing),
      () => answer(500, `server error, key=${API_KEY}`),
      () => answer(200, `not json ${API_KEY}`),
      () =>
        vi.fn<typeof fetch>(async () => {
          throw new TypeError('fetch failed');
        }),
    ];
    for (const make of cases) {
      const text = everythingIn(await searchError(make()));
      expect(text).not.toContain(API_KEY);
      expect(text).not.toContain('for key');
    }
  });
});
