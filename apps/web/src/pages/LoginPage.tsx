import { useState } from 'react';
import type { FormEvent } from 'react';
import { Navigate, useLocation } from 'react-router';
import { loginRequestSchema } from '@sp/contracts';
import { FormError, TextField, useFocusFirstError } from '../components/fields.js';
import { Logo } from '../components/Logo.js';
import { useFormState, validateWith } from '../forms.js';
import { useDocumentTitle } from '../hooks.js';
import { useSession } from '../session.js';

const LABELS = { email: 'Email address', password: 'Password' };

/** Only follow in-app paths, so a crafted link cannot send the user elsewhere. */
function destination(state: unknown): string {
  if (typeof state === 'object' && state !== null && 'from' in state) {
    const from = (state as { from: unknown }).from;
    if (typeof from === 'string' && from.startsWith('/') && !from.startsWith('//')) {
      if (from !== '/login') return from;
    }
  }
  return '/';
}

export function LoginPage() {
  useDocumentTitle('Sign in');
  const { state, signIn } = useSession();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const form = useFormState(['email', 'password']);
  const formRef = useFocusFirstError(form.errors);

  if (state.status === 'signed-in') {
    return <Navigate to={destination(location.state)} replace />;
  }
  if (state.status === 'loading') {
    return (
      <main>
        <p role="status">Loading.</p>
      </main>
    );
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void form.submit({
      validate: () => validateWith(loginRequestSchema, { email, password }, LABELS),
      send: (data) => signIn(data.email, data.password),
    });
  }

  return (
    <main className="login-page">
      <div className="login-card">
        <Logo />
        <p className="login-product">Social Publisher</p>
        <h1>Sign in</h1>
        <form noValidate onSubmit={handleSubmit} ref={formRef}>
          <FormError errors={form.errors} />
          <TextField
            label="Email address"
            type="email"
            autoComplete="username"
            value={email}
            onChange={setEmail}
            error={form.errors['email']}
          />
          <TextField
            label="Password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={setPassword}
            error={form.errors['password']}
          />
          <button type="submit" className="primary" disabled={form.pending}>
            Sign in
          </button>
        </form>
      </div>
    </main>
  );
}
