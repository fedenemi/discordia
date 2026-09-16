import { useEffect, useState } from 'react';

import { AuthScreen } from './features/auth/AuthScreen';
import {
  RecoveryScreen,
  ResetPasswordScreen,
} from './features/auth/PasswordRecoveryScreen';
import { mockAuthAdapter, useAuthSession } from '@discordia/shared';
import { RegisterScreen } from './features/auth/RegisterScreen';
import { routeFromPathname } from './features/auth/routing';
import type { AuthRoute } from './features/auth/routing';
import './styles.css';

export function App() {
  const [route, setRoute] = useState<AuthRoute>(() =>
    routeFromPathname(window.location.pathname),
  );
  const { user, logOut: clearSession } = useAuthSession();

  useEffect(() => {
    function handlePopState() {
      setRoute(routeFromPathname(window.location.pathname));
    }

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  function navigate(nextRoute: AuthRoute, replace = false) {
    const method = replace ? 'replaceState' : 'pushState';
    window.history[method](null, '', nextRoute);
    setRoute(nextRoute);
  }

  function logOut() {
    clearSession();
    navigate('/login', true);
  }

  if (route === '/home' && user) {
    return (
      <main className="authenticated-shell">
        <section aria-labelledby="welcome-title" className="welcome-card">
          <span aria-hidden="true" className="welcome-card__check">
            ✓
          </span>
          <p className="eyebrow">Sesión de demostración</p>
          <h1 id="welcome-title">¡Hola, {user.displayName}!</h1>
          <p>
            Este flujo usa datos simulados mientras se completa la integración
            con el servidor.
          </p>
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
          <button className="secondary-button" onClick={logOut} type="button">
            Cerrar sesión
          </button>
        </section>
      </main>
    );
  }

  const authRoute = route === '/home' ? '/login' : route;
  let screen = <AuthScreen login={mockAuthAdapter.login} navigate={navigate} />;
  if (authRoute === '/register') {
    screen = <RegisterScreen navigate={navigate} />;
  }
  if (authRoute === '/recover') screen = <RecoveryScreen navigate={navigate} />;
  if (authRoute === '/reset-password') {
    screen = <ResetPasswordScreen navigate={navigate} />;
  }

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
