import { useState, type FormEvent } from 'react';
import { Navigate } from 'react-router-dom';

import { BackofficeHeader } from '../components/ui/BackofficeHeader';
import { sessionMessage } from '../features/auth/messages';
import { useSession } from '../features/auth/useSession';
import { sessionStore } from '../lib/auth/session';

export function LoginPage() {
  const state = useSession();
  if (state.status === 'authenticated') return <Navigate to="/" replace />;
  const busy = state.status === 'loading';
  return (
    <main className="auth-layout">
      <BackofficeHeader />
      <section className="auth-panel" aria-labelledby="login-title">
        <h1 id="login-title">Staff sign in</h1>
        <p className="description">Sign in with your staff account.</p>
        {state.error && (
          <p className="error-message" role="alert">
            {sessionMessage(state.error)}
          </p>
        )}
        {busy && <p role="status">Checking your session…</p>}
        {state.error === 'logout_failed' ? (
          <button disabled={busy} onClick={() => void sessionStore.signOut()}>
            Retry logout
          </button>
        ) : (
          <LoginForm disabled={busy} />
        )}
        {(state.status === 'unavailable' || state.error === 'session_changed') && (
          <button
            className="secondary-button"
            disabled={busy}
            onClick={() => void sessionStore.retry()}
          >
            Restore current session
          </button>
        )}
      </section>
    </main>
  );
}

/** Keep passwords in the form only and clear them after every submission outcome. */
function LoginForm({ disabled }: { disabled: boolean }) {
  const [submitting, setSubmitting] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    setSubmitting(true);
    try {
      await sessionStore.signIn(
        String(fields.get('email')),
        String(fields.get('password')),
      );
    } finally {
      (form.elements.namedItem('password') as HTMLInputElement).value = '';
      setSubmitting(false);
    }
  }
  const busy = disabled || submitting;
  return (
    <form onSubmit={event => void submit(event)}>
      <label htmlFor="email">Email</label>
      <input
        id="email"
        name="email"
        type="email"
        autoComplete="username"
        required
        maxLength={254}
        disabled={busy}
      />
      <label htmlFor="password">Password</label>
      <input
        id="password"
        name="password"
        type="password"
        autoComplete="current-password"
        required
        maxLength={128}
        disabled={busy}
      />
      <button type="submit" disabled={busy}>
        {busy ? 'Please wait…' : 'Sign in'}
      </button>
    </form>
  );
}
