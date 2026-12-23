import { PASSWORD_LIMITS, RegisterRequestSchema } from '@seo/shared';
import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { authApi } from '../api/endpoints';
import { safeNextPath, useAuth } from '../auth/AuthProvider';
import { Field } from '../components/Field';
import { FormError } from '../components/States';
import { fieldErrors, utf8Bytes } from '../lib/forms';
import { useDocumentTitle } from '../lib/useDocumentTitle';

export function RegisterPage() {
  useDocumentTitle('Create account');
  const { signedIn } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNextPath(params.get('next'));

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const bytes = utf8Bytes(password);

  const register = useMutation({
    mutationFn: authApi.register,
    onSuccess: (user) => {
      signedIn(user);
      navigate(next, { replace: true });
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = RegisterRequestSchema.safeParse({ email, password });
    if (!parsed.success) {
      setErrors(fieldErrors(parsed.error));
      return;
    }
    setErrors({});
    register.mutate(parsed.data);
  }

  return (
    <>
      <h1>Create an account</h1>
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
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={errors.password}
          required
          hint={
            <>
              {PASSWORD_LIMITS.minBytes}–{PASSWORD_LIMITS.maxBytes} bytes. Most letters count as 1
              byte; accented letters as 2 and emoji as 4. Currently: {bytes}{' '}
              {bytes === 1 ? 'byte' : 'bytes'}.
            </>
          }
        />
        <FormError error={register.error} />
        <button type="submit" className="btn btn--primary" disabled={register.isPending}>
          {register.isPending ? 'Creating account…' : 'Create account'}
        </button>
      </form>
      <p>
        Already have an account? <Link to="/login">Log in</Link>
      </p>
    </>
  );
}
