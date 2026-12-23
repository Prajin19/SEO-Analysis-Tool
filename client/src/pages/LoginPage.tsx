import { LoginRequestSchema } from '@seo/shared';
import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { authApi } from '../api/endpoints';
import { safeNextPath, useAuth } from '../auth/AuthProvider';
import { Field } from '../components/Field';
import { FormError } from '../components/States';
import { fieldErrors } from '../lib/forms';
import { useDocumentTitle } from '../lib/useDocumentTitle';

export function LoginPage() {
  useDocumentTitle('Log in');
  const { signedIn, signOutReason } = useAuth();
  const [params] = useSearchParams();
  const next = safeNextPath(params.get('next'));

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  const login = useMutation({
    mutationFn: authApi.login,
    // No navigation here: PublicOnly sends a signed-in user on to `next`. A second redirect from
    // this page could run before the app knows the user, and bounce through /login.
    onSuccess: signedIn,
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = LoginRequestSchema.safeParse({ email, password });
    if (!parsed.success) {
      setErrors(fieldErrors(parsed.error));
      return;
    }
    setErrors({});
    login.mutate(parsed.data);
  }

  return (
    <>
      <h1>Log in</h1>
      {signOutReason === 'expired' && (
        <p className="notice" role="status">
          Your session has ended. Please log in again.
        </p>
      )}
      <form onSubmit={submit} noValidate className="stack">
        <Field
          label="Email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={errors.email}
          required
        />
        <Field
          label="Password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={errors.password}
          required
        />
        <FormError error={login.error} />
        <button type="submit" className="btn btn--primary" disabled={login.isPending}>
          {login.isPending ? 'Logging in…' : 'Log in'}
        </button>
      </form>
      <p>
        No account yet?{' '}
        <Link to={`/register${next === '/' ? '' : `?next=${encodeURIComponent(next)}`}`}>
          Create one
        </Link>
      </p>
    </>
  );
}
