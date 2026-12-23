import { describe, expect, it, vi } from 'vitest';
import {
  createGeminiClient,
  GEMINI_API_BASE,
  GeminiError,
  stripCodeFence,
} from '../../src/report/geminiClient.js';

const API_KEY = 'test-gemini-key-1234567890abcdef';
const PROMPT = { system: 'Be helpful.', user: '{"score":80}' };

/** A generateContent response whose answer is `text`. */
const answer = (text: string, finishReason = 'STOP') => ({
  candidates: [{ content: { parts: [{ text }] }, finishReason }],
});

function client(respond: () => Response | Promise<Response>) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => respond());
  return { fetch, gemini: createGeminiClient({ apiKey: API_KEY, model: 'gemini-test', fetch }) };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

async function errorOf(promise: Promise<unknown>): Promise<GeminiError> {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(GeminiError);
  return err as GeminiError;
}

describe('Gemini client: request', () => {
  it('POSTs the prompt to the model endpoint, key in a header (never in the URL), JSON output', async () => {
    const { fetch, gemini } = client(() => json(answer('{"ok":true}')));
    await expect(gemini.generateJson(PROMPT)).resolves.toEqual({ ok: true });

    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(`${GEMINI_API_BASE}/gemini-test:generateContent`);
    expect(String(url)).not.toContain(API_KEY);
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe(API_KEY);
    const body = JSON.parse(String(init?.body));
    expect(body.systemInstruction.parts[0].text).toBe(PROMPT.system);
    expect(body.contents).toEqual([{ role: 'user', parts: [{ text: PROMPT.user }] }]);
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(gemini.model).toBe('gemini-test');
  });
});

describe('Gemini client: answers', () => {
  it('ignores "thought" parts and strips a Markdown code fence', async () => {
    const { gemini } = client(() =>
      json({
        candidates: [
          {
            content: {
              parts: [
                { text: 'thinking about it…', thought: true },
                { text: '```json\n{"a":1}\n```' },
              ],
            },
            finishReason: 'STOP',
          },
        ],
      }),
    );
    await expect(gemini.generateJson(PROMPT)).resolves.toEqual({ a: 1 });
  });

  it.each([
    ['a blocked prompt', { promptFeedback: { blockReason: 'SAFETY' } }, 'GEMINI_BLOCKED'],
    ['a safety stop', answer('{}', 'SAFETY'), 'GEMINI_BLOCKED'],
    ['a truncated answer', answer('{"a":', 'MAX_TOKENS'), 'GEMINI_BAD_RESPONSE'],
    ['no candidates', { candidates: [] }, 'GEMINI_BAD_RESPONSE'],
    ['an empty answer', answer('  '), 'GEMINI_BAD_RESPONSE'],
    ['text that is not JSON', answer('Here is your report!'), 'GEMINI_BAD_RESPONSE'],
    ['an unexpected shape', { candidates: 'nope' }, 'GEMINI_BAD_RESPONSE'],
  ])('%s is a non-retryable %s', async (_name, body, code) => {
    const { gemini } = client(() => json(body));
    const err = await errorOf(gemini.generateJson(PROMPT));
    expect(err.code).toBe(code);
    expect(err.retryable).toBe(false);
  });
});

describe('Gemini client: HTTP and network errors', () => {
  it.each([
    [401, 'GEMINI_AUTH', false],
    [403, 'GEMINI_AUTH', false],
    [400, 'GEMINI_REJECTED', false],
    [404, 'GEMINI_REJECTED', false], // e.g. an unknown model
    [429, 'GEMINI_RATE_LIMITED', true],
    [500, 'GEMINI_UNAVAILABLE', true],
    [503, 'GEMINI_UNAVAILABLE', true],
  ])('HTTP %i → %s (retryable: %s)', async (status, code, retryable) => {
    const { gemini } = client(() => json({ error: { message: `secret ${API_KEY}` } }, status));
    const err = await errorOf(gemini.generateJson(PROMPT));
    expect(err.code).toBe(code);
    expect(err.retryable).toBe(retryable);
    expect(err.message).not.toContain(API_KEY); // never echoes the body
  });

  it('a timeout is retryable', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );
    const gemini = createGeminiClient({ apiKey: API_KEY, model: 'm', fetch, timeoutMs: 20 });
    const err = await errorOf(gemini.generateJson(PROMPT));
    expect(err.code).toBe('GEMINI_TIMEOUT');
    expect(err.retryable).toBe(true);
  });

  it('a network error is retryable', async () => {
    const { gemini } = client(() => {
      throw new TypeError('fetch failed');
    });
    const err = await errorOf(gemini.generateJson(PROMPT));
    expect(err.code).toBe('GEMINI_NETWORK');
    expect(err.retryable).toBe(true);
  });
});

describe('stripCodeFence', () => {
  it('unwraps ```json and ``` fences and leaves plain JSON alone', () => {
    expect(stripCodeFence('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(stripCodeFence('```\n[1]\n```')).toBe('[1]');
    expect(stripCodeFence('{"a":1}')).toBe('{"a":1}');
  });
});
