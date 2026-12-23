import type { User } from '@seo/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { setUnauthorizedHandler } from '../api/client';
import { authApi, queryKeys } from '../api/endpoints';

/**
 * Who is logged in. The session itself is only the HttpOnly cookie, which page scripts can't
 * read; the client learns the user from `GET /api/auth/me` (401 = nobody), cached by TanStack
 * Query under `queryKeys.me`. Nothing is stored in localStorage.
 *
 * Signing out never navigates by itself: it only clears the user. RequireAuth is the one place
 * that redirects a logged-out user to /login, using `signOutReason` to decide how. One
 * redirect, so two navigations can never race each other.
 */

export type AuthStatus = 'loading' | 'authenticated' | 'anonymous';

/**
 * Why the user was signed out during this visit: `logout` (they chose to) or `expired` (a
 * request was refused with 401). Null when they were never signed in.
 */
export type SignOutReason = 'logout' | 'expired' | null;

interface AuthContextValue {
  status: AuthStatus;
  user: User | null;
  signOutReason: SignOutReason;
  /** After login or registration: the server set the cookie and returned the user. */
  signedIn(user: User): void;
  /** Forget the user and everything cached for them. */
  signedOut(reason: Exclude<SignOutReason, null>): void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/** Only same-site paths, so a crafted `?next=//evil.example` can't redirect users away. */
export function safeNextPath(value: string | null): string {
  return value && value.startsWith('/') && !value.startsWith('//') ? value : '/';
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const me = useQuery({ queryKey: queryKeys.me, queryFn: authApi.me, staleTime: Infinity });
  const [signOutReason, setSignOutReason] = useState<SignOutReason>(null);

  const signedIn = useCallback(
    (user: User) => {
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== queryKeys.me[0] });
      queryClient.setQueryData(queryKeys.me, user);
      setSignOutReason(null);
    },
    [queryClient],
  );

  const signedOut = useCallback(
    (reason: Exclude<SignOutReason, null>) => {
      setSignOutReason(reason);
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== queryKeys.me[0] });
      queryClient.setQueryData(queryKeys.me, null);
    },
    [queryClient],
  );

  // Any API call answered with 401 means the session has ended (expired, or the user was
  // deleted). RequireAuth then sends the user to /login with ?next= so they come back here,
  // and the login page explains why.
  useEffect(() => {
    setUnauthorizedHandler(() => signedOut('expired'));
    return () => setUnauthorizedHandler(null);
  }, [signedOut]);

  const value = useMemo<AuthContextValue>(() => {
    const user = me.data ?? null;
    const status: AuthStatus = me.isPending ? 'loading' : user ? 'authenticated' : 'anonymous';
    return { status, user, signOutReason, signedIn, signedOut };
  }, [me.data, me.isPending, signOutReason, signedIn, signedOut]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside <AuthProvider>');
  return value;
}
