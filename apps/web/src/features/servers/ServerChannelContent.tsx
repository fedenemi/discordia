import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { refreshProfileSummaries, useRoleCatalog } from '@discordia/shared';
import type {
  useServerDetail,
  ChannelMessagesWithHistoryAdapter,
  UnreadAdapter,
  RefreshSessionHandler,
  VoiceChannelPresence,
  ProfileNamesReader,
  ProfileSummariesReader,
  ModerationAdapter,
  RolesAdapter,
  MentionOption,
  CustomEmojisAdapter,
} from '@discordia/shared';
import { ChannelConversation } from '../messages/ChannelConversation';
import { VoiceChannel } from '../voice/VoiceChannel';

const fallbackRolesAdapter: RolesAdapter = {
  list: async () => ({ roles: [], nextCursor: null }),
  create: async () => {
    throw new Error('not implemented');
  },
  selectDefault: async () => {
    throw new Error('not implemented');
  },
  delete: async () => {},
  replacePermissions: async () => {
    throw new Error('not implemented');
  },
};

type Props = {
  headerAction?: ReactNode;
  serverId: string;
  channelId: string;
  state: ReturnType<typeof useServerDetail>;
  messagesAdapter: ChannelMessagesWithHistoryAdapter;
  ownAvatarUrl?: string | null;
  profileNamesReader?: ProfileNamesReader;
  profileSummariesReader?: ProfileSummariesReader;
  voicePresence?: VoiceChannelPresence;
  unreadAdapter?: UnreadAdapter;
  moderationAdapter?: ModerationAdapter;
  refreshSession: RefreshSessionHandler;
  rolesAdapter?: RolesAdapter;
  roles?: readonly MentionOption[];
  customEmojisAdapter?: CustomEmojisAdapter;
  hidden?: boolean;
};

/** Reuse the workspace's authorized snapshot instead of opening a second watch.
 * Channel identity keys retire the previous message/presentation owner. The
 * workspace voice session retains its socket and media independently of this
 * route, so browsing another channel does not end an admitted call.
 */
export function ServerChannelContent(props: Props) {
  const {
    serverId,
    channelId,
    state,
    messagesAdapter,
    ownAvatarUrl,
    profileNamesReader,
    profileSummariesReader,
    voicePresence,
    unreadAdapter,
    moderationAdapter,
    refreshSession,
    hidden,
    headerAction,
    rolesAdapter,
    roles,
    customEmojisAdapter,
  } = props;
  const previouslyHidden = useRef(hidden);
  useEffect(() => {
    if (previouslyHidden.current && !hidden) refreshProfileSummaries();
    previouslyHidden.current = hidden;
  }, [hidden]);
  const roleCatalog = useRoleCatalog(
    serverId,
    rolesAdapter ?? fallbackRolesAdapter,
  );
  const resolvedRoles: readonly MentionOption[] = useMemo(
    () =>
      roles ??
      roleCatalog.roles.map((role) => ({
        kind: 'role' as const,
        targetId: role.id,
        name: role.name,
      })),
    [roles, roleCatalog.roles],
  );
  const server = state.data;
  if (!server) return null;
  const channel = server.channels.find((item) => item.id === channelId);
  if (!channel)
    return (
      <div className="servers-error" role="alert" hidden={hidden}>
        <p>Este canal no está disponible.</p>
        <p>Elegí otro canal en la barra de canales.</p>
      </div>
    );
  if (channel.kind === 'voice')
    return (
      <div hidden={hidden} className="server-channel-content">
        <VoiceChannel
          key={channelId}
          entryDisabled={state.stale}
          serverId={serverId}
          channelId={channelId}
          serverName={server.name}
          channelName={channel.name}
          channelTopic={channel.topic}
          refreshSession={refreshSession}
          presence={voicePresence}
          ownAvatarUrl={ownAvatarUrl}
        />
      </div>
    );
  return (
    <div hidden={hidden} className="server-channel-content">
      <ChannelConversation
        headerAction={headerAction}
        key={channelId}
        serverName={server.name}
        serverId={serverId}
        channelName={channel.name}
        channelTopic={channel.topic}
        channelId={channelId}
        adapter={messagesAdapter}
        ownAvatarUrl={ownAvatarUrl}
        profileNamesReader={profileNamesReader}
        profileSummariesReader={profileSummariesReader}
        roles={resolvedRoles}
        canManageMessages={server.canManageMessages === true}
        refreshNavigation={state.retry}
        unreadAdapter={unreadAdapter}
        moderationAdapter={moderationAdapter}
        customEmojisAdapter={customEmojisAdapter}
      />
    </div>
  );
}
