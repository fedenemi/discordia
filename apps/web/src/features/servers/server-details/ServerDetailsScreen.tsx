// apps/web/src/features/servers/server-details/ServerDetailsScreen.tsx

import './server-details.css';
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
import { ROUTES } from '../../../core/navigation/routes';
import { ServerDetails } from './ServerDetails';

export function ServerDetailsScreen({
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
