/**
 * An expected, classified failure with a stable machine-readable `code`.
 *
 * Callers branch on `code` (e.g. `BLOCKED_ADDRESS`, `TIMEOUT`), never on message text. From
 * Milestone 3 the API turns it into the shared error shape
 * `{ error: { code, message, details? } }`.
 *
 * Messages and details must never contain secrets or internal infrastructure details
 * (such as the private IP a hostname resolved to).
 */
export class AppError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details?: Readonly<Record<string, unknown>>,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'AppError';
  }
}

/** Finds the first AppError in an error's `cause` chain (libraries often wrap errors). */
export function findAppError(err: unknown): AppError | undefined {
  let current: unknown = err;
  for (let depth = 0; depth < 10 && current instanceof Error; depth++) {
    if (current instanceof AppError) return current;
    current = current.cause;
  }
  return undefined;
}
