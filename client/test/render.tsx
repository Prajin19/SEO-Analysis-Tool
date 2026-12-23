import { QueryClient } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { useLayoutEffect } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { App } from '../src/App';
import { AppProviders } from '../src/AppProviders';
import { USER } from './fixtures';
import { API, apiError, server } from './msw';

/** Notes every path the app is on, including ones it only passes through. */
function PathRecorder({ onPath }: { onPath: (path: string) => void }) {
  const { pathname } = useLocation();
  useLayoutEffect(() => {
    onPath(pathname);
  }, [onPath, pathname]);
  return null;
}

/** Renders the whole app at `route`, with a fresh cache (no retries, so errors show at once). */
export function renderApp(route = '/') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const user = userEvent.setup();
  const paths: string[] = [];
  const recordPath = (path: string) => void paths.push(path);
  const view = render(
    <MemoryRouter initialEntries={[route]}>
      <PathRecorder onPath={recordPath} />
      <AppProviders client={client}>
        <App />
      </AppProviders>
    </MemoryRouter>,
  );
  return { ...view, user, client, paths };
}

/**
 * Loads the lazily imported scan dashboard (and Recharts behind it) ahead of a test file's
 * tests. The first import costs about 3 s, more on a busy machine, and would otherwise be spent
 * inside a test's 10 s wait for the dashboard. Call it from `beforeAll` with a long timeout.
 */
export async function preloadDashboard(): Promise<void> {
  await import('../src/features/scan/dashboard/ScanDashboard');
}

/** GET /api/auth/me answers with a logged-in user. */
export function loggedIn() {
  server.use(http.get(`${API}/auth/me`, () => HttpResponse.json({ user: USER })));
}

/** GET /api/auth/me answers 401 (nobody is logged in). */
export function loggedOut() {
  server.use(http.get(`${API}/auth/me`, () => apiError(401, 'UNAUTHENTICATED', 'Log in')));
}
