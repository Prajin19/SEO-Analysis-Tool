import { screen, waitFor } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';
import { safeNextPath } from '../src/auth/AuthProvider';
import { USER } from './fixtures';
import { API, apiError, server } from './msw';
import { loggedIn, loggedOut, renderApp } from './render';

/** Empty dashboard data, so the dashboard renders without errors. */
function emptyDashboard() {
  server.use(
    http.get(`${API}/scans`, () => HttpResponse.json({ items: [], nextCursor: null })),
    http.get(`${API}/keywords`, () => HttpResponse.json({ items: [] })),
  );
}

describe('auth flow', () => {
  it('sends a logged-out user to login, then back to the page they wanted', async () => {
    loggedOut();
    emptyDashboard();
    let loginBody: unknown;
    server.use(
      http.post(`${API}/auth/login`, async ({ request }) => {
        loginBody = await request.json();
        return HttpResponse.json({ user: USER });
      }),
    );
    const { user } = renderApp('/scans?hostname=example.com');

    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeInTheDocument();
    await user.type(screen.getByLabelText('Email'), ' Ann@Example.com ');
    await user.type(screen.getByLabelText('Password'), 'correct horse battery');
    await user.click(screen.getByRole('button', { name: 'Log in' }));

    expect(await screen.findByRole('heading', { name: 'Scan history' })).toBeInTheDocument();
    // The shared schema normalized the email before sending.
    expect(loginBody).toEqual({ email: 'ann@example.com', password: 'correct horse battery' });
    expect(screen.getByLabelText('Filter by hostname')).toHaveValue('example.com');
  });

  it('shows a wrong password as a friendly message, and stays on the login page', async () => {
    loggedOut();
    server.use(
      http.post(`${API}/auth/login`, () =>
        apiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password'),
      ),
    );
    const { user } = renderApp('/login');

    await user.type(await screen.findByLabelText('Email'), 'ann@example.com');
    await user.type(screen.getByLabelText('Password'), 'wrong password');
    await user.click(screen.getByRole('button', { name: 'Log in' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Wrong email or password.');
    expect(screen.getByRole('heading', { name: 'Log in' })).toBeInTheDocument();
  });

  it('validates the login form before sending anything', async () => {
    loggedOut();
    const { user } = renderApp('/login');
    await user.click(await screen.findByRole('button', { name: 'Log in' }));
    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/valid email address/i)).toBeInTheDocument();
  });

  it('register shows the byte-based password rule and enforces it before sending', async () => {
    loggedOut();
    const { user } = renderApp('/register');
    const password = await screen.findByLabelText('Password');

    expect(screen.getByText(/8–72 bytes/)).toBeInTheDocument();
    await user.type(password, 'éé');
    expect(screen.getByText(/Currently: 4 bytes/)).toBeInTheDocument(); // é is 2 bytes in UTF-8

    await user.type(screen.getByLabelText('Email'), 'ann@example.com');
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByText(/at least 8 bytes/i)).toBeInTheDocument();
  });

  it('registering signs the user in and opens the dashboard', async () => {
    loggedOut();
    emptyDashboard();
    server.use(
      http.post(`${API}/auth/register`, () => HttpResponse.json({ user: USER }, { status: 201 })),
    );
    const { user } = renderApp('/register');

    await user.type(await screen.findByLabelText('Email'), 'ann@example.com');
    await user.type(screen.getByLabelText('Password'), 'a long passphrase');
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeInTheDocument();
    expect(screen.getByText(USER.email)).toBeInTheDocument();
  });

  it.each([
    ['/register', 'Create account'],
    ['/login', 'Log in'],
  ])('%s goes straight to the dashboard, with one redirect', async (path, button) => {
    loggedOut();
    emptyDashboard();
    server.use(http.post(`${API}/auth${path}`, () => HttpResponse.json({ user: USER })));
    const { user, paths } = renderApp(path);

    await user.type(await screen.findByLabelText('Email'), 'ann@example.com');
    await user.type(screen.getByLabelText('Password'), 'a long passphrase');
    await user.click(screen.getByRole('button', { name: button }));

    // The text comes with the dashboard's data, so any second redirect has happened by then.
    await screen.findByText(/no scans yet/i);
    expect(paths).toEqual([path, '/']);
  });

  it('a taken email is explained', async () => {
    loggedOut();
    server.use(
      http.post(`${API}/auth/register`, () => apiError(409, 'EMAIL_TAKEN', 'Email taken')),
    );
    const { user } = renderApp('/register');
    await user.type(await screen.findByLabelText('Email'), 'ann@example.com');
    await user.type(screen.getByLabelText('Password'), 'a long passphrase');
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/already exists/);
  });

  it('logout sends a body-less POST and returns to the login page', async () => {
    loggedIn();
    emptyDashboard();
    let logout: Request | undefined;
    server.use(
      http.post(`${API}/auth/logout`, ({ request }) => {
        logout = request;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const { user } = renderApp('/');

    await user.click(await screen.findByRole('button', { name: 'Log out' }));
    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeInTheDocument();
    // A deliberate logout is not presented as an expired session.
    expect(screen.queryByText(/session has ended/)).not.toBeInTheDocument();
    expect(logout?.headers.get('content-type')).toBeNull();
    expect(await logout?.text()).toBe('');
  });

  it('a 401 from any request (session ended) goes to login and explains why', async () => {
    loggedIn();
    server.use(
      http.get(`${API}/scans`, () => apiError(401, 'UNAUTHENTICATED', 'Session expired')),
      http.get(`${API}/keywords`, () => HttpResponse.json({ items: [] })),
    );
    renderApp('/scans');

    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeInTheDocument();
    expect(screen.getByText('Your session has ended. Please log in again.')).toBeInTheDocument();
  });

  it('a logged-in user visiting /login goes to the dashboard', async () => {
    loggedIn();
    emptyDashboard();
    renderApp('/login');
    expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeInTheDocument();
  });

  it('shows a loading state while the session is checked', async () => {
    server.use(
      http.get(`${API}/auth/me`, async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return HttpResponse.json({ user: USER });
      }),
    );
    emptyDashboard();
    renderApp('/');
    expect(screen.getByRole('status')).toHaveTextContent('Checking your session');
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Dashboard' })).toBeInTheDocument(),
    );
  });
});

describe('safeNextPath', () => {
  it.each([
    ['/scans?x=1', '/scans?x=1'],
    ['//evil.example/path', '/'],
    ['https://evil.example', '/'],
    [null, '/'],
    ['', '/'],
  ])('%j → %j', (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });
});
