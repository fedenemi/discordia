import { useEffect, useRef, useState } from 'react';
import {
  type AuthenticatedUser,
  type ServersAdapter,
  mockServersAdapter,
} from '@discordia/shared';
import {
  ServerList,
  ServerDetails,
  CreateServer,
  CreateChannel,
} from './ServerViews';
import './servers.css';

type Props = Readonly<{
  user: AuthenticatedUser;
  profile: () => void;
  logout: () => void;
  logoutBusy: boolean;
  logoutError: string;
  adapter?: ServersAdapter;
}>;

function useServerNavigation() {
  const [page, setPage] = useState(() => window.location.hash.slice(1));
  useEffect(() => {
    const update = () => setPage(window.location.hash.slice(1));
    window.addEventListener('popstate', update);
    window.addEventListener('hashchange', update);
    return () => {
      window.removeEventListener('popstate', update);
      window.removeEventListener('hashchange', update);
    };
  }, []);
  function navigate(next: string, replace = false) {
    window.history[replace ? 'replaceState' : 'pushState'](
      null,
      '',
      `/home${next ? `#${next}` : ''}`,
    );
    setPage(next);
  }
  return { page, navigate };
}

export function ServersScreen({
  user,
  profile,
  logout,
  logoutBusy,
  logoutError,
  adapter = mockServersAdapter,
}: Props) {
  const { page, navigate } = useServerNavigation();
  const content = useRef<HTMLElement>(null);
  useEffect(() => {
    content.current?.focus();
  }, [page]);
  return (
    <div className="servers-shell">
      <ServerSidebar
        user={user}
        logout={logout}
        logoutBusy={logoutBusy}
        logoutError={logoutError}
        home={() => navigate('')}
        profile={profile}
      />
      <main className="servers-content" ref={content} tabIndex={-1}>
        {page === 'create' ? (
          <CreateServer
            adapter={adapter}
            cancel={() => navigate('')}
            created={(server) => navigate(`server/${server.id}`, true)}
          />
        ) : page.startsWith('create-channel/') ? (
          <CreateChannel
            key={page}
            id={page.slice('create-channel/'.length)}
            adapter={adapter}
            cancel={() =>
              navigate(`server/${page.slice('create-channel/'.length)}`)
            }
            created={() =>
              navigate(`server/${page.slice('create-channel/'.length)}`, true)
            }
          />
        ) : page.startsWith('server/') ? (
          <ServerDetails
            key={page}
            id={page.slice(7)}
            adapter={adapter}
            back={() => navigate('')}
            createChannel={() =>
              navigate(`create-channel/${page.slice('server/'.length)}`)
            }
          />
        ) : (
          <ServerList
            adapter={adapter}
            create={() => navigate('create')}
            open={(id) => navigate(`server/${id}`)}
          />
        )}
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
}: Omit<Props, 'adapter'> & { home: () => void }) {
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
