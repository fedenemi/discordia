// apps/web/src/features/servers/ServersLayout.tsx

import { useEffect, useRef } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import type { AuthenticatedUser } from '@discordia/shared';
import { ROUTES } from '../../core/navigation/routes';
import './servers.css';

type Props = Readonly<{
  user: AuthenticatedUser;
  profile: () => void;
  logout: () => void;
  logoutBusy: boolean;
  logoutError: string;
}>;

export function ServersLayout({
  user,
  profile,
  logout,
  logoutBusy,
  logoutError,
}: Props) {
  const navigate = useNavigate();
  const location = useLocation();
  const content = useRef<HTMLElement>(null);

  useEffect(() => {
    content.current?.focus();
  }, [location.pathname]);

  return (
    <div className="servers-shell">
      <ServerSidebar
        user={user}
        logout={logout}
        logoutBusy={logoutBusy}
        logoutError={logoutError}
        home={() => navigate(ROUTES.HOME)}
        profile={profile}
      />
      <main className="servers-content" ref={content} tabIndex={-1}>
        <Outlet />
      </main>
    </div>
  );
}

function ServerSidebar({
  user,
  logout,
  logoutBusy,
  logoutError,
  home,
  profile,
}: Omit<Props, 'profile'> & { home: () => void; profile: () => void }) {
  return (
    <aside className="servers-sidebar">
      <div className="servers-brand">
        <span aria-hidden="true">D</span> Discordia
      </div>
      <nav aria-label="Navegación principal">
        <button
          className="servers-nav-active"
          onClick={home}
          aria-current="page"
        >
          ▦ Mis servidores
        </button>
        <button onClick={profile}>
          <span aria-hidden="true">☺</span> Mi perfil
        </button>
      </nav>
      <div className="servers-account">
        <strong>{user.displayName}</strong>
        <span>{user.email}</span>
        <button disabled={logoutBusy} onClick={logout}>
          {logoutBusy ? 'Cerrando…' : 'Cerrar sesión'}
        </button>
        <p role="alert">{logoutError}</p>
      </div>
    </aside>
  );
}
