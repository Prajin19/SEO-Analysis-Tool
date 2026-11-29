/**
 * Removes connection strings from text before it is logged. Driver errors can echo parts of
 * the URI they were given, and both MongoDB and Redis (e.g. Upstash) URIs contain a password.
 */
export function redactSecrets(text: string): string {
  return text
    .replace(/mongodb(\+srv)?:\/\/\S+/gi, 'mongodb://<redacted>')
    .replace(/rediss?:\/\/\S+/gi, 'redis://<redacted>');
}

/** A loggable one-line description of an error, with connection strings redacted. */
export function describeError(err: unknown): string {
  const text = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return redactSecrets(text);
}

/** The default error logger everywhere: one redacted line on stderr. */
export function logErrorRedacted(message: string, err: unknown): void {
  console.error(`${message}: ${describeError(err)}`);
}
