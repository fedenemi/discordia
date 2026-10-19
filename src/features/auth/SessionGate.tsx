import { Navigate, Outlet } from 'react-router-dom';

import { BackofficeHeader } from '../../components/ui/BackofficeHeader';
import { sessionStore } from '../../lib/auth/session';
import { useSession } from './useSession';
import { sessionMessage } from './messages';

export function SessionGate() {
  const state = useSession();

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
  return <Outlet />;
}
