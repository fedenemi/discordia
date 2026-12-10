import { useState, type ReactNode } from 'react';
import { NavLink } from 'react-router-dom';

import { sessionMessage } from '../../features/auth/messages';
import { useSession } from '../../features/auth/useSession';
import { sessionStore } from '../../lib/auth/session';
import { BackofficeHeader } from './BackofficeHeader';

function StaffActions() {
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
    <>
      <span className="staff-label">Staff</span>
      <button className="secondary-button" disabled={busy} onClick={() => void logout()}>
        {busy ? 'Signing out…' : 'Sign out'}
      </button>
    </>
  );
}

/** Share navigation and session feedback without making each feature own logout. */
export function AdministrationLayout({ children }: { children: ReactNode }) {
  const state = useSession();
  return (
    <div className="admin-layout">
      <BackofficeHeader>
        <StaffActions />
      </BackofficeHeader>
      <nav className="admin-navigation" aria-label="Administration">
        <p className="navigation-label">Workspace</p>
        <NavLink to="/" end>
          Overview
        </NavLink>
        <NavLink to="/servers">Servers</NavLink>
        <NavLink to="/users">Users</NavLink>
        <NavLink to="/metrics">Metrics</NavLink>
        <NavLink to="/status">Platform status</NavLink>
      </nav>
      <main className="admin-content">
        {state.error && (
          <p role="alert" className="error-message">
            {sessionMessage(state.error)}
          </p>
        )}
        {children}
      </main>
    </div>
  );
}
