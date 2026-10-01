// apps/web/src/features/servers/ServerRoutes.tsx

import {
  Navigate,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import {
  mockServersAdapter,
  mockChannelMessagesAdapter,
  type ServersAdapter,
  type ChannelMessagesWithHistoryAdapter,
  type InvitationsAdapter,
  type UnreadAdapter,
  type RefreshSessionHandler,
} from '@discordia/shared';
import { ServerDetails } from './server-details/ServerDetails';
import { ServerList } from './my-servers/ServerList';
import { CreateServer } from './my-servers/CreateServer';
import { ROUTES, serverPath } from '../../core/navigation/routes';

export function ServerListRoute({
  adapter = mockServersAdapter,
  unreadAdapter,
}: Readonly<{
  adapter?: ServersAdapter;
  unreadAdapter?: UnreadAdapter;
}>) {
  const navigate = useNavigate();
  return (
    <ServerList
      adapter={adapter}
      unreadAdapter={unreadAdapter}
      create={() => navigate(`${ROUTES.HOME}/create`)}
      open={(id) => navigate(serverPath(id))}
    />
  );
}

export function CreateServerRoute({
  adapter = mockServersAdapter,
}: Readonly<{ adapter?: ServersAdapter }>) {
  const navigate = useNavigate();
  return (
    <CreateServer
      adapter={adapter}
      cancel={() => navigate(ROUTES.HOME)}
      created={(server) => navigate(serverPath(server.id), { replace: true })}
    />
  );
}

export function ServerDetailsRoute({
  adapter = mockServersAdapter,
  messagesAdapter = mockChannelMessagesAdapter,
  refreshSession,
  invitationsAdapter,
  unreadAdapter,
}: Readonly<{
  adapter?: ServersAdapter;
  messagesAdapter?: ChannelMessagesWithHistoryAdapter;
  refreshSession: RefreshSessionHandler;
  invitationsAdapter?: InvitationsAdapter;
  unreadAdapter?: UnreadAdapter;
}>) {
  const { serverId } = useParams<{ serverId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  if (!serverId) return <Navigate to={ROUTES.HOME} replace />;

  const activeChannelId = searchParams.get('channel') ?? undefined;

  return (
    <ServerDetails
      id={serverId}
      adapter={adapter}
      messagesAdapter={messagesAdapter}
      activeChannelId={activeChannelId}
      refreshSession={refreshSession}
      back={() => navigate(ROUTES.HOME)}
      openChannel={(channelId) => setSearchParams({ channel: channelId })}
      goHome={() => setSearchParams({})}
      invitationsAdapter={invitationsAdapter}
      unreadAdapter={unreadAdapter}
    />
  );
}
