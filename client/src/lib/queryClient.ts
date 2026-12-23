import { QueryClient } from '@tanstack/react-query';
import { ApiError } from '../api/client';

/**
 * Retry a failed query once, and only when retrying can help: a network failure or a 5xx.
 * A 4xx (not found, validation, rate limited, …) would fail the same way again, and retrying
 * a 429 would only prolong the wait. Mutations (creating scans or keywords) never retry
 * automatically: the user decides.
 */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (failureCount >= 1) return false;
  if (!(error instanceof ApiError)) return false;
  return error.status === null || error.status >= 500;
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: shouldRetry, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
}
