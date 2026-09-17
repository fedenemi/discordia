import { useEffect, useState } from 'react';

import { AuthScreen } from './features/auth/AuthScreen';
import { ProfileScreen } from './features/profile/ProfileScreen';
import {
  useAuthSession,
  type LoginHandler,
  type LogoutHandler,
  type RefreshSessionHandler,
  type ProfileReader,
} from '@discordia/shared';
import { routeFromPathname } from './features/auth/routing';
import type { AuthRoute } from './features/auth/routing';
import './styles.css';

type AppProps = Readonly<{
  login: LoginHandler;
  logout: LogoutHandler;
  refreshSession: RefreshSessionHandler;
  profileReader?: ProfileReader;
}>;

const REFRESH_ADVANCE_MS = 60_000;

export function App({
  login,
  logout,
  refreshSession,
  profileReader,
}: AppProps) {
  const [route, setRoute] = useState<AuthRoute>(() =>
    routeFromPathname(window.location.pathname),
  );
  const { session, user, logOut: clearSession } = useAuthSession();
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [logoutError, setLogoutError] = useState('');

  useEffect(() => {
    function handlePopState() {
      setRoute(routeFromPathname(window.location.pathname));
    }

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    if (!session) return;
    const expiresAt = Date.parse(session.accessTokenExpiresAt);
    const delay = Number.isNaN(expiresAt)
      ? 0
      : Math.max(0, expiresAt - Date.now() - REFRESH_ADVANCE_MS);
    const timeout = window.setTimeout(() => {
      void refreshSession().catch(() => {
        clearSession();
        window.history.replaceState(null, '', '/login');
        setRoute('/login');
      });
    }, delay);
    return () => window.clearTimeout(timeout);
  }, [clearSession, refreshSession, session]);

  function navigate(nextRoute: AuthRoute, replace = false) {
    const method = replace ? 'replaceState' : 'pushState';
    window.history[method](null, '', nextRoute);
    setRoute(nextRoute);
  }

  async function logOut() {
    if (logoutBusy) return;
    setLogoutBusy(true);
    setLogoutError('');
    try {
      await logout();
      clearSession();
      navigate('/login', true);
    } catch {
      setLogoutError('No pudimos cerrar la sesión. Intentá nuevamente.');
    } finally {
      setLogoutBusy(false);
    }
  }

  if (route === '/profile' && user) {
    return (
      <ProfileScreen
        onBack={() => navigate('/home')}
        onLogout={() => void logOut()}
        logoutBusy={logoutBusy}
        logoutError={logoutError}
        reader={profileReader}
      />
    );
  }

  if (route === '/home' && user) {
    return (
      <main className="authenticated-shell">
        <section aria-labelledby="welcome-title" className="welcome-card">
          <span aria-hidden="true" className="welcome-card__check">
            ✓
          </span>
          <p className="eyebrow">Sesión activa</p>
          <h1 id="welcome-title">¡Hola, {user.displayName}!</h1>
          <p>Entraste a Discordia con tu cuenta.</p>
          <dl>
            <div>
              <dt>Usuario</dt>
              <dd>{user.displayName}</dd>
            </div>
            <div>
              <dt>Correo</dt>
              <dd>{user.email}</dd>
            </div>
          </dl>
          <button
            className="secondary-button"
            type="button"
            onClick={() => navigate('/profile')}
          >
            Ver mi perfil
          </button>
          <p aria-live="polite" className="form-status" role="alert">
            {logoutError}
          </p>
          <button
            className="secondary-button"
            disabled={logoutBusy}
            onClick={() => void logOut()}
            type="button"
          >
            {logoutBusy ? 'Cerrando…' : 'Cerrar sesión'}
          </button>
        </section>
      </main>
    );
  }

  const screen = <AuthScreen login={login} navigate={navigate} />;

  return (
    <main className="auth-shell">
      <aside aria-label="Presentación de Discordia" className="auth-pitch">
        <p className="auth-pitch__eyebrow">Tu comunidad, en un solo lugar</p>
        <h2>Volvé a la conversación.</h2>
        <p>Campañas, partidas y amigos te esperan en Discordia.</p>
      </aside>
      {screen}
    </main>
  );
}
