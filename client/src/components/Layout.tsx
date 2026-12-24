import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { authApi } from '../api/endpoints';
import { useAuth } from '../auth/AuthProvider';
import { FormError } from './States';

const NAV = [
  { to: '/', label: 'Dashboard', end: true },
  { to: '/scans/new', label: 'New scan', end: true },
  { to: '/scans', label: 'Scan history', end: true },
  { to: '/keywords', label: 'Keywords', end: false },
  { to: '/changes', label: 'Changes', end: true },
];

/**
 * The signed-in app shell: skip link, navigation, the user, logout, and the page.
 *
 * The header is a sidebar on wide screens and a wrapping top bar on narrow ones. That is only
 * CSS (`.app-shell`), so there is one navigation at every width and no open/closed state.
 */
export function Layout() {
  const { user, signedOut } = useAuth();
  const { pathname } = useLocation();
  const main = useRef<HTMLElement>(null);

  // After navigating, move keyboard and screen-reader focus to the new page's content.
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    main.current?.focus();
  }, [pathname]);

  const logout = useMutation({
    mutationFn: authApi.logout,
    // Clearing the user is enough: RequireAuth then redirects to /login.
    onSuccess: () => signedOut('logout'),
  });

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="app-header">
        <div className="app-header__inner">
          <span className="app-header__brand">SEO Analyzer</span>
          <nav aria-label="Main">
            <ul className="nav">
              {NAV.map((item) => (
                <li key={item.to}>
                  <NavLink to={item.to} end={item.end}>
                    {item.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
          <div className="app-header__user">
            <span className="muted">{user?.email}</span>
            <button
              type="button"
              className="btn btn--small"
              onClick={() => logout.mutate()}
              disabled={logout.isPending}
            >
              {logout.isPending ? 'Logging out…' : 'Log out'}
            </button>
          </div>
        </div>
        {logout.isError && (
          <div className="app-header__inner">
            <FormError error={logout.error} />
          </div>
        )}
      </header>
      <main id="main" ref={main} tabIndex={-1} className="page">
        <Outlet />
      </main>
    </div>
  );
}

/** Centered card for the login and register pages. */
export function AuthLayout() {
  return (
    <main id="main" className="auth-page">
      <div className="auth-card">
        <p className="app-header__brand">SEO Analyzer</p>
        <Outlet />
        <p>
          Just looking? <Link to="/demo">See the demo</Link>, no account needed.
        </p>
      </div>
    </main>
  );
}
