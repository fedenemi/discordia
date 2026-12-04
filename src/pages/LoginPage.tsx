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
  const challenged = state.status === 'challenge';
  return (
    <main className="auth-layout">
      <BackofficeHeader />
      <section className="auth-panel" aria-labelledby="login-title">
        <h1 id="login-title">Staff sign in</h1>
        <p className="description">
          {challenged
            ? 'Two-factor authentication is enabled for this account.'
            : 'Sign in with your staff account.'}
        </p>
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
        ) : challenged ? (
          <SecondFactorForm />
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

/**
 * Second step of a login that Users answered with a challenge instead of a session.
 * The code stays in the form and is cleared after every outcome, and switching the
 * method starts from an empty field. The store decides whether a failure allows
 * another code or sends staff back to the password step.
 */
function SecondFactorForm() {
  const [recovery, setRecovery] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const field = event.currentTarget.elements.namedItem('code') as HTMLInputElement;
    setSubmitting(true);
    try {
      await sessionStore.completeSecondFactor(
        recovery ? 'recovery' : 'totp',
        field.value.trim(),
      );
    } finally {
      field.value = '';
      setSubmitting(false);
    }
  }
  return (
    <form onSubmit={event => void submit(event)}>
      <CodeField recovery={recovery} disabled={submitting} />
      <button type="submit" disabled={submitting}>
        {submitting ? 'Please wait…' : 'Verify'}
      </button>
      <button
        type="button"
        className="secondary-button"
        disabled={submitting}
        onClick={() => setRecovery(!recovery)}
      >
        {recovery ? 'Use the authenticator app' : 'Use a recovery code'}
      </button>
      <button
        type="button"
        className="secondary-button"
        disabled={submitting}
        onClick={() => sessionStore.cancelSecondFactor()}
      >
        Back to sign in
      </button>
    </form>
  );
}

/** Bounds match Users: six digits for the app code, at most 64 characters otherwise. */
function CodeField({ recovery, disabled }: { recovery: boolean; disabled: boolean }) {
  const bounds = recovery
    ? { maxLength: 64 }
    : { maxLength: 6, pattern: '[0-9]{6}', inputMode: 'numeric' as const };
  return (
    <>
      <label htmlFor="code">
        {recovery
          ? 'Recovery code (each code works only once)'
          : '6-digit code from your authenticator app'}
      </label>
      <input
        key={recovery ? 'recovery' : 'totp'}
        id="code"
        name="code"
        autoComplete="one-time-code"
        required
        autoFocus
        disabled={disabled}
        {...bounds}
      />
    </>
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
