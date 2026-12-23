import { Navigate, Outlet, useLocation, useSearchParams } from 'react-router';
import { LoadingState } from '../components/States';
import { safeNextPath, useAuth } from './AuthProvider';

/**
 * Pages that need a session. This is the only place that redirects a logged-out user: after a
 * deliberate logout to plain /login; otherwise (session expired, or never logged in) to
 * /login?next=… so they come back here afterwards.
 */
export function RequireAuth() {
  const { status, signOutReason } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <LoadingState label="Checking your session…" />;
  if (status === 'anonymous') {
    if (signOutReason === 'logout') return <Navigate to="/login" replace />;
    const next = encodeURIComponent(`${location.pathname}${location.search}`);
    return <Navigate to={`/login?next=${next}`} replace />;
  }
  return <Outlet />;
}

/** Login and register: a logged-in user is sent on to where they were going. */
export function PublicOnly() {
  const { status } = useAuth();
  const [params] = useSearchParams();
  if (status === 'loading') return <LoadingState label="Checking your session…" />;
  if (status === 'authenticated') return <Navigate to={safeNextPath(params.get('next'))} replace />;
  return <Outlet />;
}
