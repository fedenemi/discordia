import { useState } from 'react';
import { Link } from 'react-router-dom';

import { BackofficeHeader } from '../components/ui/BackofficeHeader';
import { sessionMessage } from '../features/auth/messages';
import { useSession } from '../features/auth/useSession';
import { sessionStore } from '../lib/auth/session';

export function AdministrationPage() {
  const state = useSession();
  const [busy, setBusy] = useState(false);

  async function logout() {
    setBusy(true);
    try {
      await sessionStore.signOut();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="admin-layout">
      <BackofficeHeader>
        <span className="staff-label">Staff</span>
        <button
          className="secondary-button"
          disabled={busy}
          onClick={() => void logout()}
        >
          {busy ? 'Signing out…' : 'Sign out'}
        </button>
      </BackofficeHeader>
      <nav className="admin-navigation" aria-label="Administration">
        <p className="navigation-label">Workspace</p>
        <Link to="/" aria-current="page">
          Overview
        </Link>
      </nav>
      <main className="admin-content">
        {state.error && (
          <p role="alert" className="error-message">
            {sessionMessage(state.error)}
          </p>
        )}
        <h1>Administration</h1>
        <p className="description">Platform management</p>
        <section className="admin-tools" aria-labelledby="tools-title">
          <h2 id="tools-title">Administrative tools</h2>
          <p>User and server management is not available yet.</p>
        </section>
      </main>
    </div>
  );
}
