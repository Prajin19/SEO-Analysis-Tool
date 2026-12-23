import type { ZodError } from 'zod';

/** The first message per top-level field, e.g. `{ email: 'email must be a valid email address' }`. */
export function fieldErrors(error: ZodError): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const issue of error.issues) {
    const field = String(issue.path[0] ?? 'form');
    errors[field] ??= sentence(issue.message);
  }
  return errors;
}

/** The shared schemas' messages start lowercase ("email must be …"); show them as sentences. */
export function sentence(message: string): string {
  return message.charAt(0).toUpperCase() + message.slice(1) + (message.endsWith('.') ? '' : '.');
}

/** UTF-8 byte length, the unit of the password rule (bcrypt uses at most 72 bytes). */
export function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).length;
}
