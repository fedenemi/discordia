import { useEffect, useRef, useState } from 'react';
import {
  type AuthenticatedUser,
  type ServersAdapter,
  type InvitationsAdapter,
  type UnreadAdapter,
  mockServersAdapter,
  type ChannelMessagesAdapter,
  mockChannelMessagesAdapter,
} from '@discordia/shared';
import {
  ServerList,
  ServerDetails,
  CreateServer,
  ChannelRoute,
} from './ServerViews';
import { AppSidebar } from '../../components/ui/AppSidebar';
import './servers.css';

type Props = Readonly<{
  user: AuthenticatedUser;
  profile: () => void;
  logout: () => void;
  logoutBusy: boolean;
  logoutError: string;
  adapter?: ServersAdapter;
  messagesAdapter?: ChannelMessagesAdapter;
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
      <AppSidebar
        user={user}
        logout={logout}
        logoutBusy={logoutBusy}
        logoutError={logoutError}
        home={() => navigate('')}
        profile={profile}
      />
      <main
        className={`servers-content${channelMatch ? ' servers-content--chat' : ''}`}
        ref={content}
        tabIndex={-1}
      >
        {channelMatch ? (
          <ChannelRoute
            key={page}
            serverId={channelMatch[1]}
            channelId={channelMatch[2]}
            serversAdapter={adapter}
            messagesAdapter={messagesAdapter}
            unreadAdapter={unreadAdapter}
            openChannel={(channelId) =>
              navigate(`server/${channelMatch[1]}/channel/${channelId}`)
            }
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
