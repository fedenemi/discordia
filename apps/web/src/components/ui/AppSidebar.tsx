import type { AuthenticatedUser } from '@discordia/shared';
import { BrandMark } from '../../features/auth/components/BrandMark';

type Props = Readonly<{
  user: AuthenticatedUser;
  home: () => void;
  profile: () => void;
  logout: () => void;
  logoutBusy: boolean;
  logoutError: string;
  active?: 'servers' | 'profile';
}>;

/** Presentation-only navigation: the caller retains route and session ownership. */
export function AppSidebar(props: Props) {
  const { home, profile, active = 'servers' } = props;
  return (
    <aside className="servers-sidebar">
      <div className="servers-brand" title="Discordia" aria-label="Discordia">
        <BrandMark />
      </div>
      <nav aria-label="Navegación principal">
        <button
          onClick={home}
          aria-label="Mis servidores"
          aria-current={active === 'servers' ? 'page' : undefined}
        >
          <span className="nav-icon" aria-hidden="true">
            ▦
          </span>
          <span>Servidores</span>
        </button>
        <button
          onClick={profile}
          aria-label="Mi perfil"
          aria-current={active === 'profile' ? 'page' : undefined}
        >
          <span className="nav-icon" aria-hidden="true">
            ☺
          </span>
          <span>Perfil</span>
        </button>
      </nav>
      <SidebarAccount {...props} active={active} />
    </aside>
  );
}

function SidebarAccount({
  user,
  logout,
  logoutBusy,
  logoutError,
  active,
}: Pick<Props, 'user' | 'logout' | 'logoutBusy' | 'logoutError' | 'active'>) {
  return (
    <div className="servers-account">
      <span
        className="account-avatar"
        title={`${user.displayName} · ${user.email}`}
        aria-label={user.displayName}
      >
        {user.displayName.trim().slice(0, 2).toLocaleUpperCase('es-AR')}
      </span>
      {active !== 'profile' && (
        <>
          <button
            disabled={logoutBusy}
            onClick={logout}
            aria-label={logoutBusy ? 'Cerrando…' : 'Cerrar sesión'}
            title="Cerrar sesión"
          >
            <span className="nav-icon" aria-hidden="true">
              ↪
            </span>
            <span>{logoutBusy ? 'Cerrando…' : 'Salir'}</span>
          </button>
          {logoutError && <p role="alert">{logoutError}</p>}
        </>
      )}
    </div>
  );
}
