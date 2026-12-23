import { z } from 'zod';
import { AppError } from '../lib/errors.js';

/**
 * Minimal client for the Gemini API's `generateContent` REST endpoint, used to write scan
 * reports. Same approach as `serperClient.ts`:
 *
 * - **Plain `fetch`, not safeHttp:** the host is fixed and trusted (Google), not chosen by a
 *   user, so there is no SSRF risk. Only data derived from the scanned page travels, in the body.
 * - **No SDK:** one POST with a JSON body is all we need. A hand-written client keeps the
 *   request, the timeout and the error classification visible and easy to test with a fake
 *   `fetch`, and avoids a dependency whose API has changed several times.
 * - **JSON only, validated by us:** the request asks for `application/json` output; the
 *   caller validates the parsed JSON with Zod. We deliberately don't rely on the API's own
 *   schema-enforcement fields (their names have changed between API versions); the Zod
 *   check plus the rules-based fallback is what actually guarantees a valid report.
 * - **The API key goes in the `x-goog-api-key` header, never the URL**, so it can't leak
 *   through logged URLs. Errors carry only the HTTP status and a fixed message.
 * - **Classified errors:** `GeminiError.retryable` says whether trying again can help
 *   (429, 5xx, timeouts, network errors). Bad keys, rejected requests, blocked prompts and
 *   unusable answers are not retried: the caller falls back to the rules report at once.
 */

export const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
/** Generous: a report is a few hundred tokens, but models may think before answering. */
export const GEMINI_TIMEOUT_MS = 30_000;
export const GEMINI_MAX_OUTPUT_TOKENS = 4096;
/** Low temperature: we want consistent, factual advice, not creative variety. */
export const GEMINI_TEMPERATURE = 0.2;

export type GeminiErrorCode =
  | 'GEMINI_AUTH'
  | 'GEMINI_RATE_LIMITED'
  | 'GEMINI_UNAVAILABLE'
  | 'GEMINI_TIMEOUT'
  | 'GEMINI_NETWORK'
  | 'GEMINI_REJECTED'
  | 'GEMINI_BLOCKED'
  | 'GEMINI_BAD_RESPONSE';

const RETRYABLE: ReadonlySet<GeminiErrorCode> = new Set([
  'GEMINI_RATE_LIMITED',
  'GEMINI_UNAVAILABLE',
  'GEMINI_TIMEOUT',
  'GEMINI_NETWORK',
]);

export class GeminiError extends AppError {
  readonly retryable: boolean;

  constructor(
    public override readonly code: GeminiErrorCode,
    message: string,
    details?: { status?: number; reason?: string },
    options?: { cause?: unknown },
  ) {
    super(code, message, details, options);
    this.name = 'GeminiError';
    this.retryable = RETRYABLE.has(code);
  }
}

export interface GeminiPrompt {
  /** Instructions (the "system" role): fixed text written by us. */
  system: string;
  /** The data to work on. */
  user: string;
}

export interface GeminiClient {
  readonly model: string;
  /**
   * Sends the prompt and returns the answer parsed as JSON (not yet validated).
   * @throws GeminiError
   */
  generateJson(prompt: GeminiPrompt): Promise<unknown>;
}

/** The parts of a generateContent response we rely on. Unknown fields are ignored. */
const GenerateContentResponseSchema = z.object({
  promptFeedback: z.object({ blockReason: z.string().optional() }).optional(),
  candidates: z
    .array(
      z.object({
        content: z
          .object({
            parts: z
              .array(z.object({ text: z.string().optional(), thought: z.boolean().optional() }))
              .optional(),
          })
          .optional(),
        finishReason: z.string().optional(),
      }),
    )
    .optional(),
});

/** Maps a non-2xx status to an error. */
export function classifyGeminiStatus(status: number): GeminiError {
  const details = { status };
  if (status === 401 || status === 403) {
    return new GeminiError('GEMINI_AUTH', 'Gemini rejected the API key', details);
  }
  if (status === 429) {
    return new GeminiError('GEMINI_RATE_LIMITED', 'Gemini rate limit or quota reached', details);
  }
  if (status === 408 || status >= 500) {
    return new GeminiError('GEMINI_UNAVAILABLE', `Gemini is unavailable (HTTP ${status})`, details);
  }
  return new GeminiError(
    'GEMINI_REJECTED',
    `Gemini rejected the request (HTTP ${status})`,
    details,
  );
}

/** Models sometimes wrap JSON in a Markdown code fence even when asked not to. */
export function stripCodeFence(text: string): string {
  const match = /^\s*```(?:json)?\s*\n([\s\S]*?)\n?\s*```\s*$/i.exec(text);
  return match?.[1] ?? text;
}

/** Extracts the answer text from a response body, or throws a non-retryable error. */
export function extractJson(body: unknown): unknown {
  const parsed = GenerateContentResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new GeminiError('GEMINI_BAD_RESPONSE', 'Gemini returned an unexpected response');
  }
  const blockReason = parsed.data.promptFeedback?.blockReason;
  if (blockReason) {
    throw new GeminiError('GEMINI_BLOCKED', 'Gemini blocked the prompt', { reason: blockReason });
  }
  const candidate = parsed.data.candidates?.[0];
  if (!candidate) {
    throw new GeminiError('GEMINI_BAD_RESPONSE', 'Gemini returned no answer');
  }
  // STOP is a normal end. MAX_TOKENS means truncated JSON; SAFETY and others mean no usable
  // answer. A missing finishReason is accepted if the text parses.
  if (candidate.finishReason !== undefined && candidate.finishReason !== 'STOP') {
    throw new GeminiError(
      candidate.finishReason === 'SAFETY' ? 'GEMINI_BLOCKED' : 'GEMINI_BAD_RESPONSE',
      'Gemini did not finish its answer',
      { reason: candidate.finishReason },
    );
  }
  // Thinking models may return their reasoning as parts marked `thought`; only the answer counts.
  const text = (candidate.content?.parts ?? [])
    .filter((part) => part.thought !== true)
    .map((part) => part.text ?? '')
    .join('');
  if (text.trim() === '') {
    throw new GeminiError('GEMINI_BAD_RESPONSE', 'Gemini returned an empty answer');
  }
  try {
    return JSON.parse(stripCodeFence(text));
  } catch {
    throw new GeminiError('GEMINI_BAD_RESPONSE', 'Gemini returned text that is not JSON');
  }
}

export interface GeminiClientOptions {
  apiKey: string;
  model: string;
  /** Injectable for tests. Defaults to Node's global fetch. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export function createGeminiClient({
  apiKey,
  model,
  fetch: fetchImpl = fetch,
  timeoutMs = GEMINI_TIMEOUT_MS,
}: GeminiClientOptions): GeminiClient {
  const url = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;
  return {
    model,
    async generateJson({ system, user }) {
      let response: Response;
      let text: string;
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: system }] },
            contents: [{ role: 'user', parts: [{ text: user }] }],
            generationConfig: {
              responseMimeType: 'application/json',
              temperature: GEMINI_TEMPERATURE,
              maxOutputTokens: GEMINI_MAX_OUTPUT_TOKENS,
            },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        text = await response.text();
      } catch (err) {
        if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
          throw new GeminiError('GEMINI_TIMEOUT', `Gemini did not respond within ${timeoutMs} ms`);
        }
        throw new GeminiError('GEMINI_NETWORK', 'Could not reach Gemini', undefined, {
          cause: err,
        });
      }

      if (!response.ok) throw classifyGeminiStatus(response.status);

      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw new GeminiError('GEMINI_BAD_RESPONSE', 'Gemini returned invalid JSON', {
          status: response.status,
        });
      }
      return extractJson(body);
    },
  };
}
