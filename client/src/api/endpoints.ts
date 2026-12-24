import {
  AuthResponseSchema,
  ChangeListResponseSchema,
  ComparisonResponseSchema,
  KeywordListResponseSchema,
  KeywordSchema,
  RankingListResponseSchema,
  ScanListResponseSchema,
  ScanSchema,
  ScanTrendsResponseSchema,
  type ChangeListResponse,
  type ComparisonResponse,
  type CreateKeywordRequest,
  type Keyword,
  type LoginRequest,
  type RankingSnapshot,
  type RegisterRequest,
  type Scan,
  type ScanListResponse,
  type ScanTrendsResponse,
  type User,
} from '@seo/shared';
import { ApiError, request } from './client';

/**
 * Every API call the client makes, typed with the shared schemas. Components never call
 * `fetch` (an ESLint rule enforces that); they call these functions, usually through
 * TanStack Query hooks keyed by `queryKeys`.
 */

export const queryKeys = {
  me: ['me'] as const,
  scans: (hostname?: string) => ['scans', hostname ?? ''] as const,
  scan: (id: string) => ['scan', id] as const,
  keywords: ['keywords'] as const,
  changes: (id: string) => ['changes', id] as const,
  comparison: (id: string) => ['comparison', id] as const,
  rankings: (id: string, from?: string, to?: string) =>
    ['rankings', id, from ?? '', to ?? ''] as const,
};

export const authApi = {
  /** The logged-in user, or null when there is no valid session. */
  async me(): Promise<User | null> {
    try {
      const { user } = await request('/auth/me', {
        schema: AuthResponseSchema,
        ignoreUnauthorized: true,
      });
      return user;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return null;
      throw err;
    }
  },

  async login(credentials: LoginRequest): Promise<User> {
    const { user } = await request('/auth/login', {
      method: 'POST',
      body: credentials,
      schema: AuthResponseSchema,
      ignoreUnauthorized: true, // a wrong password is a 401 too, not an expired session
    });
    return user;
  },

  async register(details: RegisterRequest): Promise<User> {
    const { user } = await request('/auth/register', {
      method: 'POST',
      body: details,
      schema: AuthResponseSchema,
    });
    return user;
  },

  /** Body-less POST: no Content-Type needed, but the browser still sends Origin. */
  logout: () => request('/auth/logout', { method: 'POST', ignoreUnauthorized: true }),
};

export const scansApi = {
  /** Runs the scan synchronously; resolves when it has finished (completed or failed). */
  create: (url: string) => request('/scans', { method: 'POST', body: { url }, schema: ScanSchema }),

  list: (options: {
    limit?: number;
    cursor?: string;
    hostname?: string;
  }): Promise<ScanListResponse> =>
    request('/scans', {
      query: {
        limit: options.limit === undefined ? undefined : String(options.limit),
        cursor: options.cursor,
        hostname: options.hostname,
      },
      schema: ScanListResponseSchema,
    }),

  /** Completed scans as plottable numbers, newest first. `from`: ISO 8601 with a timezone. */
  trends: (from?: string): Promise<ScanTrendsResponse> =>
    request('/scans/trends', { query: { from }, schema: ScanTrendsResponseSchema }),

  get: (id: string): Promise<Scan> =>
    request(`/scans/${encodeURIComponent(id)}`, { schema: ScanSchema }),
};

export const keywordsApi = {
  list: async (): Promise<Keyword[]> =>
    (await request('/keywords', { schema: KeywordListResponseSchema })).items,

  create: (keyword: CreateKeywordRequest): Promise<Keyword> =>
    request('/keywords', { method: 'POST', body: keyword, schema: KeywordSchema }),

  remove: (id: string) => request(`/keywords/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  /** Sets the page to scan daily; null stops it. */
  setPage: (id: string, url: string | null): Promise<Keyword> =>
    request(`/keywords/${encodeURIComponent(id)}/page`, {
      method: 'PUT',
      body: { url },
      schema: KeywordSchema,
    }),

  /** The changes to the watched page, each with a verdict, newest first. */
  changes: (id: string): Promise<ChangeListResponse> =>
    request(`/keywords/${encodeURIComponent(id)}/changes`, { schema: ChangeListResponseSchema }),

  /** The latest comparison with the pages above, and whether a new one is possible. */
  comparison: (id: string): Promise<ComparisonResponse> =>
    request(`/keywords/${encodeURIComponent(id)}/comparison`, { schema: ComparisonResponseSchema }),

  /** Reads the pages now; resolves when that has finished. */
  compare: (id: string): Promise<ComparisonResponse> =>
    request(`/keywords/${encodeURIComponent(id)}/comparison`, {
      method: 'POST',
      schema: ComparisonResponseSchema,
    }),

  /** `from` / `to`: ISO 8601 date-times with a timezone (both inclusive). Newest first. */
  rankings: async (
    id: string,
    range: { from?: string; to?: string } = {},
  ): Promise<RankingSnapshot[]> =>
    (
      await request(`/keywords/${encodeURIComponent(id)}/rankings`, {
        query: { from: range.from, to: range.to },
        schema: RankingListResponseSchema,
      })
    ).items,
};
