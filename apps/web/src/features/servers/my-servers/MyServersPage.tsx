import {
  type ChannelMessagesWithHistoryAdapter,
  type InvitationsAdapter,
  type ServersAdapter,
  type UnreadAdapter,
} from '@discordia/shared';
import { ServersScreen } from '../ServersScreen';

type Props = Readonly<{
  user: {
    email: string;
    displayName: string;
  };
  profile: () => void;
  logout: () => void;
  logoutBusy: boolean;
  logoutError: string;
  adapter?: ServersAdapter;
  messagesAdapter?: ChannelMessagesWithHistoryAdapter;
  invitationsAdapter?: InvitationsAdapter;
  unreadAdapter?: UnreadAdapter;
}>;

export function MyServersPage({
  user,
  profile,
  logout,
  logoutBusy,
  logoutError,
  adapter,
  messagesAdapter,
  invitationsAdapter,
  unreadAdapter,
}: Props) {
  return (
    <ServersScreen
      user={user}
      profile={profile}
      logout={logout}
      logoutBusy={logoutBusy}
      logoutError={logoutError}
      adapter={adapter}
      messagesAdapter={messagesAdapter}
      invitationsAdapter={invitationsAdapter}
      unreadAdapter={unreadAdapter}
    />
  );
}
