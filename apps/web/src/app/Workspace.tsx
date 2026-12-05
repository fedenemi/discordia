import {
  takeSessionResume,
  useAuthSession,
  useNotificationSession,
  useOwnProfile,
  useOwnershipTransferOfferServers,
  useServerList,
  useServerUnreadSnapshots,
  useVoiceRoom,
  type ProfileReader,
  type ServerSummary,
  type ThemeName,
} from '@discordia/shared';
import { AnimatePresence } from 'motion/react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { Logo } from '../design/Logo';
import { Menu, type MenuAnchor } from '../design/overlays';
import { OwnershipOfferBanner } from '../features/admin/OwnershipOfferBanner';
import { neighbour, railServers } from '../features/servers/navigation';
import {
  QuickSwitcher,
  type SwitcherEntry,
} from '../features/servers/QuickSwitcher';
import {
  CreateServerDialog,
  JoinServerDialog,
} from '../features/servers/ServerDialogs';
import { ServerWorkspace } from '../features/servers/ServerWorkspace';
import {
  NotificationCentre,
  SettingsDialog,
  type NotificationTarget,
} from '../features/social/AccountDialogs';
import {
  DirectConversationView,
  DirectHeader,
  DirectList,
} from '../features/social/DirectMessages';
import {
  PeopleProvider,
  useDirects,
  type PeopleActions,
  usePresenceTone,
} from '../features/social/people';
import { ProfileCard } from '../features/social/ProfileCard';
import { CallLayer } from '../features/voice/Calls';
import { VoiceDock } from '../features/voice/Voice';
import { ChannelList, type ListChannel } from '../shell/ChannelList';
import { ServerRail } from '../shell/ServerRail';
import { Shell } from '../shell/Shell';
import { UserDock } from '../shell/UserDock';
import type { SocialServices } from '../platform/services';
import { useServices } from './SignedIn';

export type WorkspaceProps = {
  theme: ThemeName;
  onToggleTheme: () => void;
  onLogOut: () => void;
  /** Invitation token taken from the address bar at startup. */
  invitationToken?: string;
};

type Overlay =
  | { kind: 'add'; anchor: MenuAnchor }
  | { kind: 'create' }
  | { kind: 'join'; token?: string }
  | { kind: 'switcher' }
  | { kind: 'settings' }
  | { kind: 'notifications' }
  | { kind: 'profile'; userId: string };

type Keys = {
  servers: readonly ServerSummary[];
  selected: string;
  select: (id: string) => void;
  openSwitcher: () => void;
  markAllRead: () => void;
};

/**
 * Workspace-wide shortcuts: Ctrl+K opens the switcher, Ctrl+Alt+↑/↓ moves
 * between servers (with Home as the first stop) and Shift+Esc marks everything
 * as read.
 */
function useWorkspaceKeys(keys: Keys) {
  const { servers, selected, select, openSwitcher, markAllRead } = keys;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      if (mod && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        openSwitcher();
      } else if (event.shiftKey && event.key === 'Escape') {
        event.preventDefault();
        markAllRead();
      } else if (mod && event.altKey && event.key.startsWith('Arrow')) {
        const stops = [{ id: 'home' }, ...servers];
        const step = event.key === 'ArrowUp' ? -1 : 1;
        const next = neighbour(stops, selected, step);
        if (!next || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        select(next.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [servers, selected, select, openSwitcher, markAllRead]);
}

const noopProfileReader: ProfileReader = async (user) => ({
  displayName: user.displayName,
  avatarUrl: null,
  description: null,
  registeredAt: null,
});

type HomeProps = Record<'rail' | 'dock', React.ReactNode> & {
  name: string;
  ownAvatarUrl?: string | null;
};

/**
 * Home: the direct-message list in the sidebar and the open conversation in
 * the main column. Without direct messages (the preview) it is a welcome page.
 */
function Home({ rail, dock, name, ownAvatarUrl }: HomeProps) {
  const { attachmentsBase } = useServices();
  const directs = useDirects();
  return (
    <Shell
      rail={rail}
      dock={dock}
      sidebar={
        <ChannelList
          title="Mensajes directos"
          categories={[]}
          onSelect={() => undefined}
          status={
            directs ? (
              <DirectList model={directs} />
            ) : (
              <p className="channel-list__empty">
                Todavía no hay conversaciones.
              </p>
            )
          }
        />
      }
      topBar={directs ? <DirectHeader model={directs} /> : <h1>Inicio</h1>}
    >
      {directs?.selected ? (
        <DirectConversationView
          model={directs}
          ownAvatarUrl={ownAvatarUrl}
          attachmentsBase={attachmentsBase}
        />
      ) : (
        <div className="empty-state">
          <Logo className="empty-state__logo" size={88} />
          <h2>¡Hola, {name}!</h2>
          <p>Elegí un servidor o una conversación para empezar.</p>
        </div>
      )}
    </Shell>
  );
}

type ChannelSource = {
  channels: readonly ListChannel[];
  select: (id: string) => void;
};

function switcherEntries(
  servers: readonly ServerSummary[],
  current: ServerSummary | undefined,
  source: ChannelSource,
  selectServer: (id: string) => void,
): SwitcherEntry[] {
  return [
    ...source.channels.map((channel) => ({
      id: `channel-${channel.id}`,
      label: channel.name,
      hint: current?.name ?? '',
      icon: channel.kind === 'voice' ? ('volume' as const) : ('hash' as const),
      onSelect: () => source.select(channel.id),
    })),
    ...servers.map((server) => ({
      id: `server-${server.id}`,
      label: server.name,
      hint: 'Servidor',
      icon: 'users' as const,
      onSelect: () => selectServer(server.id),
    })),
  ];
}

type AccountOverlayProps = Pick<
  OverlaysProps,
  'serverNames' | 'onOpenTarget' | 'onProfileUpdated'
> & { overlay: Overlay; social: SocialServices; onClose: () => void };

/** The dialogs that belong to the account rather than to a server. */
function AccountOverlay({
  overlay,
  social,
  onClose,
  ...rest
}: AccountOverlayProps) {
  if (overlay.kind === 'settings') {
    return (
      <SettingsDialog
        social={social}
        onClose={onClose}
        onProfileUpdated={rest.onProfileUpdated}
      />
    );
  }
  if (overlay.kind === 'profile') {
    return (
      <ProfileCard userId={overlay.userId} social={social} onClose={onClose} />
    );
  }
  if (overlay.kind === 'notifications') {
    return (
      <NotificationCentre
        social={social}
        onClose={onClose}
        serverNames={rest.serverNames}
        onOpen={rest.onOpenTarget}
      />
    );
  }
  return null;
}

function addServerItems(setOverlay: (overlay: Overlay) => void) {
  return [
    {
      label: 'Crear un servidor',
      onSelect: () => setOverlay({ kind: 'create' }),
    },
    {
      label: 'Unirme con una invitación',
      onSelect: () => setOverlay({ kind: 'join' }),
    },
  ];
}

type OverlaysProps = {
  overlay: Overlay | undefined;
  setOverlay: (overlay: Overlay | undefined) => void;
  onEntered: (serverId: string) => void;
  entries: SwitcherEntry[];
  serverNames: ReadonlyMap<string, string>;
  onOpenTarget: (target: NotificationTarget) => void;
  onProfileUpdated: () => void;
};

function Overlays(props: OverlaysProps) {
  const { overlay, setOverlay, onEntered, entries } = props;
  const { social } = useServices();
  const close = () => setOverlay(undefined);
  const addItems = addServerItems(setOverlay);
  return (
    <AnimatePresence>
      {overlay?.kind === 'add' ? (
        <Menu
          key="add"
          label="Agregar un servidor"
          anchor={overlay.anchor}
          onClose={close}
          items={addItems}
        />
      ) : null}
      {overlay?.kind === 'create' ? (
        <CreateServerDialog
          key="create"
          onClose={close}
          onCreated={(created) => onEntered(created.id)}
        />
      ) : null}
      {overlay?.kind === 'join' ? (
        <JoinServerDialog
          key="join"
          initialToken={overlay.token}
          onClose={close}
          onJoined={onEntered}
        />
      ) : null}
      {overlay?.kind === 'switcher' ? (
        <QuickSwitcher key="switcher" onClose={close} entries={entries} />
      ) : null}
      {social && overlay ? (
        <AccountOverlay
          // Prefixed: this renders for every overlay kind, and a key shared
          // with a sibling dialog makes AnimatePresence keep a stale copy.
          key={`account-${overlay.kind}`}
          overlay={overlay}
          social={social}
          onClose={close}
          serverNames={props.serverNames}
          onOpenTarget={props.onOpenTarget}
          onProfileUpdated={props.onProfileUpdated}
        />
      ) : null}
    </AnimatePresence>
  );
}

function sameChannels(
  a: readonly ListChannel[],
  b: readonly ListChannel[],
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (channel, index) =>
        channel.id === b[index].id &&
        channel.name === b[index].name &&
        channel.kind === b[index].kind,
    )
  );
}

const NO_CHANNELS: ChannelSource = { channels: [], select: () => undefined };

/**
 * The signed-in frame: the server rail with live unread state, the selected
 * server (or Home), and the overlays that belong to no single server — adding a
 * server and the quick switcher.
 */
function useWorkspaceState(invitationToken: string | undefined) {
  const { servers: adapter } = useServices();
  const list = useServerList(adapter);
  const ids = useMemo(() => list.data.map((server) => server.id), [list.data]);
  const { snapshots } = useServerUnreadSnapshots(ids);
  useOwnershipTransferOfferServers(list.data);
  const { markAll } = useNotificationSession();
  const [selected, setSelected] = useState('home');
  const [source, setSource] = useState(NO_CHANNELS);
  const [overlay, setOverlay] = useState<Overlay | undefined>(
    invitationToken ? { kind: 'join', token: invitationToken } : undefined,
  );
  const select = useCallback((id: string) => {
    setSource(NO_CHANNELS);
    setSelected(id);
  }, []);
  const reportChannels = useCallback(
    (channels: readonly ListChannel[], pick: (id: string) => void) =>
      // Navigation data is rebuilt on every render, so only a real change may
      // update state; otherwise reporting would re-render in a loop.
      setSource((previous) =>
        previous.select === pick && sameChannels(previous.channels, channels)
          ? previous
          : { channels, select: pick },
      ),
    [],
  );
  useWorkspaceKeys({
    servers: list.data,
    selected,
    select,
    openSwitcher: useCallback(() => setOverlay({ kind: 'switcher' }), []),
    markAllRead: useCallback(() => void markAll(), [markAll]),
  });
  return {
    list,
    snapshots,
    selected,
    select,
    source,
    reportChannels,
    overlay,
    setOverlay,
    server: list.data.find((entry) => entry.id === selected),
  };
}

/** Where the joined voice room is, for the dock strip. */
function voiceLabel(
  servers: readonly ServerSummary[],
  serverId: string | undefined,
): string {
  return servers.find((item) => item.id === serverId)?.name ?? 'Canal de voz';
}

type DockProps = {
  name: string;
  email: string;
  avatarUrl?: string | null;
  label: string;
  onOpen: ((kind: 'settings' | 'notifications') => void) | undefined;
  actions: Omit<WorkspaceProps, 'invitationToken'>;
};

/** Bottom of the sidebar: the voice strip while in a room, then the user. */
function Dock({ name, email, avatarUrl, label, onOpen, actions }: DockProps) {
  const { session } = useAuthSession();
  const tone = usePresenceTone(session?.identity.userId);
  return (
    <>
      <VoiceDock label={label} />
      <UserDock
        name={name}
        detail={email}
        avatarUrl={avatarUrl}
        presence={tone ?? 'online'}
        onOpenSettings={onOpen && (() => onOpen('settings'))}
        onOpenNotifications={onOpen && (() => onOpen('notifications'))}
        {...actions}
      />
    </>
  );
}

function Rail({ state }: { state: ReturnType<typeof useWorkspaceState> }) {
  const { list } = state;
  return (
    <ServerRail
      servers={railServers(list.data, state.snapshots)}
      selected={state.selected}
      onSelect={state.select}
      onAdd={(anchor) => state.setOverlay({ kind: 'add', anchor })}
      onLoadMore={list.nextCursor ? () => void list.loadMore() : undefined}
    />
  );
}

/**
 * Navigation to people and to notification targets, and the return to the
 * channel that was open when the previous session of this user expired.
 */
function useDestinations(state: ReturnType<typeof useWorkspaceState>) {
  const { select, setOverlay } = state;
  const directs = useDirects();
  const [focus, setFocus] = useState<{ serverId: string; channelId: string }>();
  const userId = useAuthSession().session?.identity.userId;
  useEffect(() => {
    const resume = userId ? takeSessionResume(userId) : undefined;
    if (!resume) return;
    setFocus(resume);
    select(resume.serverId);
  }, [userId, select]);
  const people = useMemo<PeopleActions>(
    () => ({
      openProfile: (userId) => setOverlay({ kind: 'profile', userId }),
      openDirect: (recipient) => {
        directs?.select(recipient);
        select('home');
      },
    }),
    [directs, select, setOverlay],
  );
  function openTarget(target: NotificationTarget) {
    if (target.kind === 'direct') {
      people.openDirect({ userId: target.userId, name: target.name });
      return;
    }
    setFocus(target);
    select(target.serverId);
  }
  return { people, openTarget, focus };
}

export function Workspace({ invitationToken, ...dockActions }: WorkspaceProps) {
  const { user } = useAuthSession();
  const { social } = useServices();
  const ownProfile = useOwnProfile(social?.readProfile ?? noopProfileReader);
  // The last confirmed profile, so re-reading it after a save does not flash
  // the dock back to initials.
  const { profile } = ownProfile;
  const avatarUrl = profile?.avatarUrl ?? null;
  const state = useWorkspaceState(invitationToken);
  const { list, server, select, setOverlay } = state;
  const { people, openTarget, focus } = useDestinations(state);
  const room = useVoiceRoom();
  const name = profile?.displayName || user?.displayName || 'Tu cuenta';
  const rail = <Rail state={state} />;
  const dock = (
    <Dock
      name={name}
      email={user?.email ?? ''}
      avatarUrl={avatarUrl}
      label={voiceLabel(list.data, room.serverId)}
      onOpen={social ? (kind) => setOverlay({ kind }) : undefined}
      actions={dockActions}
    />
  );
  return (
    <PeopleProvider actions={people}>
      <Main
        state={state}
        rail={rail}
        dock={dock}
        name={name}
        ownAvatarUrl={avatarUrl}
        focusChannelId={
          focus?.serverId === server?.id ? focus?.channelId : undefined
        }
      />
      <Overlays
        overlay={state.overlay}
        setOverlay={setOverlay}
        onEntered={(id) => {
          setOverlay(undefined);
          list.retry();
          select(id);
        }}
        entries={switcherEntries(list.data, server, state.source, select)}
        serverNames={new Map(list.data.map((item) => [item.id, item.name]))}
        onOpenTarget={openTarget}
        onProfileUpdated={ownProfile.retry}
      />
      {social ? <CallLayer names={social.profileSummaries} /> : null}
    </PeopleProvider>
  );
}

type MainProps = HomeProps & {
  state: ReturnType<typeof useWorkspaceState>;
  focusChannelId: string | undefined;
};

/** The selected server, or Home, below any ownership offer made to the user. */
function Main({ state, focusChannelId, ...frame }: MainProps) {
  const { server, list, select } = state;
  return (
    <>
      <OwnershipOfferBanner />
      {server ? (
        <ServerWorkspace
          key={server.id}
          server={server}
          rail={frame.rail}
          dock={frame.dock}
          focusChannelId={focusChannelId}
          self={{ name: frame.name, avatarUrl: frame.ownAvatarUrl }}
          onChannels={state.reportChannels}
          onLeft={(id) => {
            list.remove(id);
            select('home');
          }}
        />
      ) : (
        <Home {...frame} />
      )}
    </>
  );
}
