import { useEffect } from 'react';
import { Navigate, Outlet } from 'react-router-dom';

import { BackofficeHeader } from '../../components/ui/BackofficeHeader';
import { sessionStore } from '../../lib/auth/session';
import { liveGateway } from '../../lib/live/liveGateway';
import { useLiveReconnecting } from '../../lib/live/useLiveRefresh';
import { useSession } from './useSession';
import { sessionMessage } from './messages';

export function SessionGate() {
  const state = useSession();
  // The socket follows the session by itself: it connects on login, reconnects
  // on token renewal and closes on logout.
  useEffect(() => liveGateway.start(), []);
  const reconnecting = useLiveReconnecting();

  if (state.status === 'loading') {
    return (
      <main className="auth-layout">
        <BackofficeHeader />
        <p role="status" className="auth-panel">
          Checking your session…
        </p>
      </main>
    );
  }
  if (state.status === 'unavailable') {
    return (
      <main className="auth-layout">
        <BackofficeHeader />
        <section className="auth-panel">
          <h1>Session unavailable</h1>
          <p role="alert">{sessionMessage(state.error)}</p>
          <button onClick={() => void sessionStore.retry()}>Retry session check</button>
        </section>
      </main>
    );
  }
  if (state.status !== 'authenticated') {
    return <Navigate to="/login" replace />;
  }
  return (
    <>
      {reconnecting && (
        <p role="status" className="live-reconnecting">
          Reconnecting… changes made elsewhere will appear when the connection returns.
        </p>
      )}
      <Outlet />
    </>
  );
}
