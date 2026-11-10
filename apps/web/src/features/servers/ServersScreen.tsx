import { ConnectedDirectMessages } from '../directMessages/DirectSession';
import { ConnectedNotificationCenter } from '../notifications/ConnectedNotificationCenter';
import { ServerRail } from './ServerRail';
import {
  ServerDeletionProvider,
  ServerDeletionFeedback,
} from './ServerDeletion';
import { VoiceSessionProvider, useVoiceSession } from '../voice/VoiceSession';
import { useServerRail } from './useServerRail';
import { useEffect, useRef, useState } from 'react';
import {
  useServerList,
  useRetiredServerIds,
  useOwnProfile,
  useServerUnreadSnapshots,
  useOptionalNotificationSession,
  type ProfileReader,
  type AuthenticatedUser,
  type ServersAdapter,
  type RoleMembersAdapter,
  type RolesAdapter,
  type ChannelRoleOverridesAdapter,
  type MemberRolesAdapter,
  type ProfileNamesReader,
  type ProfileSummariesReader,
  refreshProfileSummaries,
  type ModerationAdapter,
  type InvitationsAdapter,
  type UnreadAdapter,
  mockServersAdapter,
  type ChannelMessagesWithHistoryAdapter,
  type RefreshSessionHandler,
  type VoicePresenceAdapter,
  type OwnershipTransfersAdapter,
  type ServerDeletionRecoveryStore,
  type MessageSearchReader,
} from '@discordia/shared';
import { ServerDetails } from './ServerViews';
import { CreateServer } from './CreateServer';
import './servers.css';
import './workspace.css';
import './community-lounge.css';
import { useRegistrationDashboardReveal } from '../auth/RegistrationEnergy';
import './dashboard-reveal.css';

type Props = Readonly<{
  active?: boolean;
  user: AuthenticatedUser;
  profileReader?: ProfileReader;
  profile: () => void;
  initialServerId?: string;
  rememberServer?: (id?: string) => void;
  logout: () => void;
  logoutBusy: boolean;
  logoutError: string;
  adapter?: ServersAdapter;
  rolesAdapter: RolesAdapter & RoleMembersAdapter;
  channelRoleOverridesAdapter?: ChannelRoleOverridesAdapter;
  roleMemberNamesReader?: ProfileNamesReader;
  memberRolesAdapter?: RolesAdapter & MemberRolesAdapter;
  profileNamesReader?: ProfileNamesReader;
  profileSummariesReader?: ProfileSummariesReader;
  moderationAdapter?: ModerationAdapter;
  messagesAdapter: ChannelMessagesWithHistoryAdapter;
  invitationsAdapter?: InvitationsAdapter;
  unreadAdapter?: UnreadAdapter;
  voicePresenceAdapter?: VoicePresenceAdapter;
  refreshSession: RefreshSessionHandler;
  ownershipTransfersAdapter?: OwnershipTransfersAdapter;
  deletionRecoveryStore?: ServerDeletionRecoveryStore;
  messageSearchReader?: MessageSearchReader;
}>;

/** Welcome screens only introduce selection during the current login. Remember
 * each server's channel so rail selection and old history entries cannot return
 * to its introduction. Profile and creation overlay this owner without replacing
 * its active conversation or draft; only real workspace navigation changes page.
 */
function useServerNavigation(
  initialServerId?: string,
  rememberServer?: (id?: string) => void,
) {
  const retired = useRetiredServerIds();
  const terminal = useRef(retired);
  terminal.current = retired;
  const lastServer = useRef(initialServerId);
  const lastChannels = useRef(new Map<string, string>());
  const departedServers = useRef(new Set<string>());
  const [creating, setCreating] = useState(
    () =>
      window.location.pathname === '/home' &&
      window.location.hash === '#create',
  );
  const [page, setPage] = useState(
    () =>
      (window.location.pathname === '/home' &&
      window.location.hash !== '#create'
        ? window.location.hash.slice(1)
        : '') || (initialServerId ? `server/${initialServerId}` : ''),
  );
  function resolve(next: string) {
    if (!next && lastServer.current) next = `server/${lastServer.current}`;
    const id = next.match(/^server\/([^/]+)/)?.[1];
    if (id && (departedServers.current.has(id) || terminal.current.has(id)))
      return '';
    if (id) {
      lastServer.current = id;
      rememberServer?.(id);
      const channel = next.match(/^server\/[^/]+\/channel\/([^/]+)$/)?.[1];
      if (channel) lastChannels.current.set(id, channel);
      else if (next === `server/${id}` && lastChannels.current.has(id))
        return `server/${id}/channel/${lastChannels.current.get(id)}`;
    }
    return next;
  }
  useEffect(() => {
    const update = () => {
      // Profile is a modal route over this mounted workspace. Its fragment must
      // not replace the active conversation, draft, or server navigation owner.
      if (window.location.pathname !== '/home') return;
      const creating = window.location.hash === '#create';
      setCreating(creating);
      if (creating) return;
      const next = resolve(window.location.hash.slice(1));
      if (window.location.hash.slice(1) !== next)
        window.history.replaceState(null, '', `/home${next ? `#${next}` : ''}`);
      setPage(next);
    };
    update();
    window.addEventListener('popstate', update);
    window.addEventListener('hashchange', update);
    return () => {
      window.removeEventListener('popstate', update);
      window.removeEventListener('hashchange', update);
    };
  }, []);
  function navigate(next: string, replace = false) {
    const selected = next.match(/^server\/([^/]+)/)?.[1];
    if (selected && terminal.current.has(selected)) return;
    if (selected) departedServers.current.delete(selected);
    next = resolve(next);
    // Replace the introduction when entering its first channel; previous bare
    // server entries are also resolved above when reached through browser Back.
    if (next.startsWith(`${page}/channel/`)) replace = true;
    window.history[replace ? 'replaceState' : 'pushState'](
      null,
      '',
      `/home${next ? `#${next}` : ''}`,
    );
    setCreating(next === 'create');
    if (next !== 'create') setPage(next);
  }
  function forget(id: string) {
    departedServers.current.add(id);
    lastChannels.current.delete(id);
    if (lastServer.current === id) {
      lastServer.current = undefined;
      rememberServer?.(undefined);
    }
    if (page.match(/^server\/([^/]+)/)?.[1] === id) navigate('', true);
  }
  return { page, navigate, creating, forget };
}

export function ServersScreen(props: Props) {
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') refreshProfileSummaries();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  const navigation = useServerNavigation(
    props.initialServerId,
    props.rememberServer,
  );
  return (
    <VoiceSessionProvider
      refreshSession={props.refreshSession}
      openChannel={(target) =>
        navigation.navigate(
          `server/${target.serverId}/channel/${target.channelId}`,
        )
      }
    >
      <ServersWorkspace {...props} navigation={navigation} />
    </VoiceSessionProvider>
  );
}

function ServersWorkspace({
  active = true,
  user,
  profileReader,
  profile,
  logout,
  logoutBusy,
  logoutError,
  navigation,
  adapter = mockServersAdapter,
  rolesAdapter,
  channelRoleOverridesAdapter,
  roleMemberNamesReader,
  memberRolesAdapter,
  profileNamesReader,
  profileSummariesReader,
  moderationAdapter,
  messagesAdapter,
  invitationsAdapter,
  unreadAdapter,
  voicePresenceAdapter,
  refreshSession,
  ownershipTransfersAdapter,
  deletionRecoveryStore,
  messageSearchReader,
}: Props & { navigation: ReturnType<typeof useServerNavigation> }) {
  const { page, navigate, creating } = navigation;
  // Keep the creation owner alive until the shared dialog finishes its exit.
  // Reopening during that exit retains the current draft and interrupts dismissal.
  const [creationPresent, setCreationPresent] = useState(creating);
  useEffect(() => {
    if (creating) setCreationPresent(true);
  }, [creating]);
  const list = useServerList(adapter);
  const notifications = useOptionalNotificationSession();
  const voice = useVoiceSession();
  const retired = useRetiredServerIds();
  const [departureNotice, setDepartureNotice] = useState('');
  function unavailable(id: string, reason?: string) {
    if (reason !== 'server_deleted') list.remove(id);
    notifications?.removeScopes([id]);
    if (
      voice?.target?.serverId === id &&
      ['microphone', 'connecting', 'joined'].includes(voice.state.status)
    )
      voice.leave();
    navigation.forget(id);
    setDepartureNotice(
      reason === 'server_deleted'
        ? 'Este servidor fue eliminado.'
        : 'Este servidor ya no está disponible.',
    );
  }
  const currentWithdrawal = useRef(unavailable);
  currentWithdrawal.current = unavailable;
  useEffect(() => {
    retired.forEach((id) => currentWithdrawal.current(id, 'server_deleted'));
  }, [retired]);
  function departed(id: string) {
    list.remove(id);
    notifications?.removeScopes([id]);
    if (voice?.target?.serverId === id) voice.leave();
    navigation.forget(id);
    setDepartureNotice('Ya no formás parte de este servidor.');
  }
  const ownProfile = useOwnProfile(profileReader);
  const unread = useServerUnreadSnapshots(
    list.data.map((server) => server.id),
    unreadAdapter,
  );
  const rail = useServerRail(page);
  const { phase, cancel } = useRegistrationDashboardReveal();
  useEffect(() => {
    if (page) cancel();
  }, [page, cancel]);
  const content = useRef<HTMLElement>(null);
  const focusedPage = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (rail.expanded || focusedPage.current === page) return;
    content.current?.focus();
    focusedPage.current = page;
  }, [page, rail.expanded]);
  const channelMatch = page.match(/^server\/([^/]+)\/channel\/([^/]+)$/);
  return (
    <ServerDeletionProvider
      selectedServerId={
        active && !creating ? page.match(/^server\/([^/]+)/)?.[1] : undefined
      }
      adapter={adapter}
      store={deletionRecoveryStore}
      onUnavailable={(id) => unavailable(id)}
      onTerminal={(operation) =>
        unavailable(operation.serverId, 'server_deleted')
      }
    >
      <div
        className="servers-shell"
        data-dashboard-reveal={!page && phase !== 'idle' ? phase : undefined}
      >
        <ServerRail
          rail={rail}
          list={list}
          unread={unread}
          user={user}
          reader={profileReader}
          selected={page.startsWith('server/') ? page.split('/')[1] : undefined}
          create={() => {
            rail.close();
            navigate('create');
          }}
          open={(id) => navigate(`server/${id}`)}
          profile={profile}
          logout={logout}
          logoutBusy={logoutBusy}
          logoutError={logoutError}
          unreadAdapter={unreadAdapter}
          messagesAdapter={messagesAdapter}
        />
        <main
          className="servers-content"
          ref={content}
          tabIndex={-1}
          inert={rail.expanded}
        >
          <ServerDeletionFeedback />
          {departureNotice && (
            <p role="status" className="servers-feedback">
              {departureNotice}
            </p>
          )}
          {page === 'notifications' ? (
            <ConnectedNotificationCenter navigate={navigate} />
          ) : page === 'direct' ? (
            <ConnectedDirectMessages
              ownAvatarUrl={
                ownProfile.state.status === 'ready'
                  ? ownProfile.state.profile.avatarUrl
                  : undefined
              }
            />
          ) : page.startsWith('server/') ? (
            <ServerDetails
              unavailable={unavailable}
              departed={() => departed(page.split('/')[1])}
              key={page.split('/')[1]}
              id={page.split('/')[1]}
              selectedChannelId={channelMatch?.[2]}
              messagesAdapter={messagesAdapter}
              ownAvatarUrl={
                ownProfile.state.status === 'ready'
                  ? ownProfile.state.profile.avatarUrl
                  : undefined
              }
              adapter={adapter}
              rolesAdapter={rolesAdapter}
              channelRoleOverridesAdapter={channelRoleOverridesAdapter}
              roleMemberNamesReader={roleMemberNamesReader}
              memberRolesAdapter={memberRolesAdapter}
              profileNamesReader={profileNamesReader}
              profileSummariesReader={profileSummariesReader}
              moderationAdapter={moderationAdapter}
              back={rail.expand}
              openChannel={(channelId) =>
                navigate(`server/${page.split('/')[1]}/channel/${channelId}`)
              }
              invitationsAdapter={invitationsAdapter}
              unreadAdapter={unreadAdapter}
              voicePresenceAdapter={voicePresenceAdapter}
              refreshSession={refreshSession}
              ownershipTransfersAdapter={ownershipTransfersAdapter}
              messageSearchReader={messageSearchReader}
            />
          ) : (
            <section className="server-start">
              <h1 data-dashboard-heading tabIndex={-1}>
                Empezá a conversar
              </h1>
              <p>
                Elegí un servidor en la barra lateral para empezar a chatear.
              </p>
              <p className="server-start-hint">
                Para crear uno, usá el botón + de la barra lateral.
              </p>
            </section>
          )}
        </main>
      </div>
      {(creating || creationPresent) && (
        <CreateServer
          open={creating}
          onClosed={() => setCreationPresent(false)}
          adapter={adapter}
          cancel={() => navigate(page, true)}
          created={(server) => {
            list.retry();
            navigate(`server/${server.id}`, true);
          }}
        />
      )}
    </ServerDeletionProvider>
  );
}
