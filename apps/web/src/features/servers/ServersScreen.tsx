// apps/web/src/features/servers/my-servers/ServersScreen.tsx
import { useEffect, useRef, useState } from 'react';
import {
  type AuthenticatedUser,
  type ServersAdapter,
  type InvitationsAdapter,
  type UnreadAdapter,
  mockServersAdapter,
  type ChannelMessagesWithHistoryAdapter,
  mockChannelMessagesAdapter,
} from '@discordia/shared';
import './servers.css';
import { CreateServer } from './my-servers/CreateServer';
import { ServerDetails } from './server-details/ServerDetails';
import { ServerList } from './my-servers/ServerList';
import { ChannelRoute } from './ServerViews';

type Props = Readonly<{
  user: AuthenticatedUser;
  profile: () => void;
  logout: () => void;
  logoutBusy: boolean;
  logoutError: string;
  adapter?: ServersAdapter;
  messagesAdapter?: ChannelMessagesWithHistoryAdapter;
  invitationsAdapter?: InvitationsAdapter;
  unreadAdapter?: UnreadAdapter;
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
  messagesAdapter = mockChannelMessagesAdapter,
  invitationsAdapter,
  unreadAdapter,
}: Props) {
  const { page, navigate } = useServerNavigation();
  const content = useRef<HTMLElement>(null);
  useEffect(() => {
    content.current?.focus();
  }, [page]);
  const channelMatch = page.match(/^server\/([^/]+)\/channel\/([^/]+)$/);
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
        {channelMatch ? (
          <ChannelRoute
            key={page}
            serverId={channelMatch[1]}
            channelId={channelMatch[2]}
            serversAdapter={adapter}
            messagesAdapter={messagesAdapter}
            unreadAdapter={unreadAdapter}
            back={() => navigate(`server/${channelMatch[1]}`)}
          />
        ) : page === 'create' ? (
          <CreateServer
            adapter={adapter}
            cancel={() => navigate('')}
            created={(server) => navigate(`server/${server.id}`, true)}
          />
        ) : page.startsWith('server/') ? (
          <ServerDetails
            key={page}
            id={page.slice(7)}
            adapter={adapter}
            back={() => navigate('')}
            openChannel={(channelId) =>
              navigate(`${page}/channel/${channelId}`)
            }
            invitationsAdapter={invitationsAdapter}
            unreadAdapter={unreadAdapter}
          />
        ) : (
          <ServerList
            adapter={adapter}
            create={() => navigate('create')}
            open={(id) => navigate(`server/${id}`)}
            unreadAdapter={unreadAdapter}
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
