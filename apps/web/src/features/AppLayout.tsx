// apps/web/src/features/AppLayout.tsx

import { useEffect, useRef } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Bell, Grid2X2, MessageCircle, User } from 'lucide-react';
import type { AuthenticatedUser } from '@discordia/shared';
import { ROUTES } from '../core/navigation/routes';
import './servers/servers.css';

type Tab = 'chats' | 'home' | 'notifications' | 'profile';

type Props = Readonly<{
  user: AuthenticatedUser;
  logout: () => void;
  logoutBusy: boolean;
  logoutError: string;
}>;

/**
 * Main shell of the logged-in app: the navigation bar (4 tabs,
 * the same as on mobile) + whatever belongs in <Outlet />.
 *
 * Intentionally, this does NOT wrap the server detail screen
 * (server/:serverId) -- that screen is full-screen, outside this
 * layout, because it already has its own channel sidebar.
 */
export function AppLayout({ user, logout, logoutBusy, logoutError }: Props) {
  const navigate = useNavigate();
  const location = useLocation();
  const content = useRef<HTMLElement>(null);

  useEffect(() => {
    if (location.pathname === ROUTES.PROFILE) return;
    content.current?.focus();
  }, [location.pathname]);

  const activeTab = tabForPathname(location.pathname);

  return (
    <div className="servers-shell">
      <AppNavSidebar
        user={user}
        logout={logout}
        logoutBusy={logoutBusy}
        logoutError={logoutError}
        active={activeTab}
        navigateTo={(route) => navigate(route)}
      />

      <main className="servers-content" ref={content} tabIndex={-1}>
        <Outlet />
      </main>
    </div>
  );
}

function tabForPathname(pathname: string): Tab | undefined {
  if (pathname.startsWith(ROUTES.CHATS)) return 'chats';
  if (pathname.startsWith(ROUTES.NOTIFICATIONS)) return 'notifications';
  if (pathname.startsWith(ROUTES.PROFILE)) return 'profile';
  if (pathname.startsWith(ROUTES.HOME)) return 'home';
  return undefined;
}

function AppNavSidebar({
  user,
  logout,
  logoutBusy,
  logoutError,
  active,
  navigateTo,
}: Omit<Props, 'logoutBusy' | 'logoutError'> &
  Pick<Props, 'logoutBusy' | 'logoutError'> & {
    active: Tab | undefined;
    navigateTo: (route: string) => void;
  }) {
  return (
    <aside className="servers-sidebar">
      <div className="servers-brand">
        <span aria-hidden="true">D</span> Discordia
      </div>

      <nav aria-label="Navegación principal">
        <NavButton
          active={active === 'chats'}
          icon={<MessageCircle size={18} aria-hidden="true" />}
          label="Chats"
          onClick={() => navigateTo(ROUTES.CHATS)}
        />

        <NavButton
          active={active === 'home'}
          icon={<Grid2X2 size={18} aria-hidden="true" />}
          label="Mis servidores"
          onClick={() => navigateTo(ROUTES.HOME)}
        />

        <NavButton
          active={active === 'notifications'}
          icon={<Bell size={18} aria-hidden="true" />}
          label="Notificaciones"
          onClick={() => navigateTo(ROUTES.NOTIFICATIONS)}
        />

        <NavButton
          active={active === 'profile'}
          icon={<User size={18} aria-hidden="true" />}
          label="Mi perfil"
          onClick={() => navigateTo(ROUTES.PROFILE)}
        />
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

function NavButton({
  active,
  icon,
  label,
  onClick,
}: Readonly<{
  active: boolean;
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}>) {
  return (
    <button
      className={active ? 'servers-nav-active' : undefined}
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
    >
      <span className="servers-nav-icon" aria-hidden="true">
        {icon}
      </span>

      {label}
    </button>
  );
}
