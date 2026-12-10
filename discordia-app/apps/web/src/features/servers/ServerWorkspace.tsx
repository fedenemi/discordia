import {
  useActionToastMessage,
  useChannelPeople,
  useNotificationMutes,
  useNotificationSession,
  useReorderNavigation,
  useServerDetail,
  useAuthSession,
  useVoicePresence,
  type VoiceChannelPresence,
  type ServerChannel,
  type ServerDetail,
  type ServerSummary,
} from '@discordia/shared';
import { AnimatePresence } from 'motion/react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';

import { useServices } from '../../app/SignedIn';
import { Icon } from '../../design/icons';
import { Menu, type MenuAnchor, type MenuItem } from '../../design/overlays';
import { Button, IconButton, Skeleton } from '../../design/primitives';
import {
  ChannelList,
  type ListCategory,
  type ListChannel,
} from '../../shell/ChannelList';
import { Shell } from '../../shell/Shell';
import {
  CreateCategoryDialog,
  CreateChannelDialog,
  DeleteChannelDialog,
  EditChannelDialog,
} from './ChannelDialogs';
import {
  categoryItems,
  channelItems,
  serverItems,
  type MenuContext,
  type ServerDialog,
} from './menus';
import {
  channelMove,
  flatChannels,
  groupChannels,
  neighbour,
} from './navigation';
import { ChannelPermissionsDialog } from '../admin/ChannelPermissionsDialog';
import { sectionsFor } from '../admin/sections';
import { ServerSettings } from '../admin/ServerSettings';
import { Conversation } from '../messages/Conversation';
import { PeoplePanel, usePeoplePanelPreference } from '../messages/PeoplePanel';
import { SearchPanel } from '../messages/SearchPanel';
import { VoiceRoomPanel, withSelf, type VoiceSelf } from '../voice/Voice';
import { LeaveServerDialog } from './ServerDialogs';

type OpenMenu = { label: string; anchor: MenuAnchor; items: MenuItem[] };

const UNAVAILABLE: Record<string, string> = {
  forbidden: 'Ya no tenés acceso a este servidor.',
  server_deleted: 'Este servidor fue eliminado.',
  server_suspended: 'Este servidor está suspendido.',
};

function SidebarStatus({
  detail,
}: {
  detail: ReturnType<typeof useServerDetail>;
}) {
  if (detail.data) return undefined;
  if (detail.loading) {
    return (
      <div className="channel-list__status" role="status" aria-label="Cargando">
        <Skeleton width="50%" />
        <Skeleton />
        <Skeleton width="80%" />
        <Skeleton width="65%" />
      </div>
    );
  }
  const reason = detail.unavailableReason;
  return (
    <div className="channel-list__status" role="alert">
      {(reason && UNAVAILABLE[reason]) ||
        detail.error ||
        'No pudimos cargar los canales.'}
      {detail.accessDenied || reason ? null : (
        <Button variant="ghost" onClick={detail.retry}>
          Reintentar
        </Button>
      )}
    </div>
  );
}

/** Alt+↑ / Alt+↓ move between channels in sidebar order. */
function useChannelKeys(
  channels: readonly ListChannel[],
  current: string | undefined,
  select: (id: string) => void,
) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      const next = neighbour(
        channels,
        current,
        event.key === 'ArrowUp' ? -1 : 1,
      );
      if (!next) return;
      event.preventDefault();
      select(next.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [channels, current, select]);
}

/** Ctrl+F opens the server's message search instead of the browser's find. */
function useSearchKey(open: () => void) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'f')
        return;
      event.preventDefault();
      open();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // The opener only sets state; it does not need to re-subscribe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

type AdminHostProps = {
  dialog: Extract<ServerDialog, { kind: 'settings' | 'channel-permissions' }>;
  server: ServerSummary;
  onClose: () => void;
  onRefresh: () => void;
};

/**
 * Administration needs the loaded server detail and the admin adapters; it
 * renders nothing in the preview, where neither exists.
 */
function AdminHost({ dialog, server, onClose, onRefresh }: AdminHostProps) {
  const { servers, admin } = useServices();
  const detail = useServerDetail(server.id, servers);
  if (!admin || !detail.data) return null;
  const props = {
    server: detail.data,
    admin,
    onClose,
    onRefresh: () => {
      detail.retry();
      onRefresh();
    },
  };
  return dialog.kind === 'settings' ? (
    <ServerSettings {...props} sections={sectionsFor(detail.data)} />
  ) : (
    <ChannelPermissionsDialog {...props} channel={dialog.channel} />
  );
}

type DialogHostProps = {
  dialog: ServerDialog | undefined;
  server: ServerSummary;
  onClose: () => void;
  onChanged: () => void;
  onRefresh: () => void;
  onLeft: () => void;
};

function DialogHost({
  dialog,
  server,
  onClose,
  onChanged,
  onRefresh,
  onLeft,
}: DialogHostProps) {
  const { servers } = useServices();
  if (!dialog) return null;
  const base = { serverId: server.id, onClose, onDone: onChanged };
  switch (dialog.kind) {
    case 'create-channel':
      return <CreateChannelDialog {...base} categoryId={dialog.categoryId} />;
    case 'create-category':
      return <CreateCategoryDialog {...base} />;
    case 'edit-channel':
      return <EditChannelDialog {...base} channel={dialog.channel} />;
    case 'delete-channel':
      return <DeleteChannelDialog {...base} channel={dialog.channel} />;
    case 'settings':
    case 'channel-permissions':
      return (
        <AdminHost
          dialog={dialog}
          server={server}
          onClose={onClose}
          onRefresh={onRefresh}
        />
      );
    case 'leave':
      return servers.membership ? (
        <LeaveServerDialog
          server={server}
          membership={servers.membership}
          onClose={onClose}
          onLeft={onLeft}
        />
      ) : null;
  }
}

type OpenFn = (label: string, anchor: MenuAnchor, items: MenuItem[]) => void;

/** Sidebar callbacks; they exist only once the navigation has loaded. */
function sidebarActions(
  context: MenuContext,
  title: string,
  open: OpenFn,
  setDialog: (dialog: ServerDialog) => void,
): Partial<React.ComponentProps<typeof ChannelList>> {
  return {
    onTitleMenu: (anchor) => open(title, anchor, serverItems(context)),
    onChannelMenu: (item, anchor) =>
      open(item.name, anchor, channelItems(context, item.id)),
    onCategoryMenu: (item, anchor) =>
      open(item.name, anchor, categoryItems(context, item)),
    onCategoryAdd: (categoryId) =>
      setDialog({ kind: 'create-channel', categoryId }),
    onMoveChannel: (id, categoryId, index) => {
      const move = channelMove(context.categories, id, categoryId, index);
      if (move) context.reorder(move);
    },
  };
}

type Heading = { channel: ServerChannel | undefined; title: string };

type SidePanelKind = 'search' | 'people';
type TopBarProps = Heading & {
  panel: SidePanelKind | undefined;
  /** False hides the people button: the list is not readable in this channel. */
  peopleAvailable: boolean;
  onToggle: (kind: SidePanelKind) => void;
};

function TopBar({
  channel,
  title,
  panel,
  peopleAvailable,
  onToggle,
}: TopBarProps) {
  // The right panel hosts one thing at a time: channel people or the search.
  return (
    <>
      {channel ? (
        <Icon name={channel.kind === 'voice' ? 'volume' : 'hash'} />
      ) : null}
      <h1>{channel?.name ?? title}</h1>
      {channel?.topic ? (
        <span className="shell__topic">{channel.topic}</span>
      ) : null}
      <span className="shell__topbar-spacer" />
      {peopleAvailable ? (
        <IconButton
          label="Personas del canal"
          active={panel === 'people'}
          onClick={() => onToggle('people')}
        >
          <Icon name="users" />
        </IconButton>
      ) : null}
      <IconButton
        label={panel === 'search' ? 'Cerrar búsqueda' : 'Buscar mensajes'}
        active={panel === 'search'}
        onClick={() => onToggle('search')}
      >
        <Icon name="search" />
      </IconButton>
    </>
  );
}

function Intro({ channel, title }: Heading) {
  return (
    <div className="empty-state">
      <span className="empty-state__orb" aria-hidden="true" />
      <h2>{channel ? `#${channel.name}` : title}</h2>
      <p>
        {channel
          ? 'Los canales de voz llegan en una próxima etapa.'
          : 'Elegí un canal para empezar.'}
      </p>
    </div>
  );
}

type ServerOverlaysProps = {
  menu: OpenMenu | undefined;
  dialog: ServerDialog | undefined;
  server: ServerSummary;
  onCloseMenu: () => void;
  onCloseDialog: () => void;
  onChanged: () => void;
  onRefresh: () => void;
  onLeft: () => void;
};

function ServerOverlays(props: ServerOverlaysProps) {
  const { menu, dialog } = props;
  return (
    <AnimatePresence>
      {menu ? <Menu key="menu" {...menu} onClose={props.onCloseMenu} /> : null}
      {dialog ? (
        <DialogHost
          key={dialog.kind}
          dialog={dialog}
          server={props.server}
          onClose={props.onCloseDialog}
          onChanged={props.onChanged}
          onRefresh={props.onRefresh}
          onLeft={props.onLeft}
        />
      ) : null}
    </AnimatePresence>
  );
}

export type ServerWorkspaceProps = {
  server: ServerSummary;
  rail: ReactNode;
  dock: ReactNode;
  /** Channel to show first, e.g. the one a notification points at. */
  focusChannelId?: string;
  /** The signed-in user's own profile, already loaded for the dock. */
  self: VoiceSelf;
  /** Called after the user leaves or loses the server. */
  onLeft: (serverId: string) => void;
  /** Reports the visible channels, for the quick switcher. */
  onChannels: (
    channels: readonly ListChannel[],
    select: (id: string) => void,
  ) => void;
};

/**
 * One server: its live navigation in the sidebar, the context menus and dialogs
 * that manage it, and the selected channel in the main column. It is keyed by
 * server id by its parent, so nothing from one server leaks into the next.
 */
type VoiceRosters = Readonly<Record<string, VoiceChannelPresence>>;

/** Add the people inside each voice channel to the sidebar rows. */
function withVoices(
  categories: readonly ListCategory[],
  rosters: VoiceRosters,
): ListCategory[] {
  return categories.map((category) => ({
    ...category,
    channels: category.channels.map((channel) => ({
      ...channel,
      participants: rosters[channel.id]?.participants.map((item) => ({
        id: item.participant_id,
        name: item.displayName,
        pending: item.namePending,
      })),
    })),
  }));
}

/**
 * Who is in each of the server's voice channels, watched live. The user's own
 * entries take the profile the dock already shows, so they never wait for the
 * Users lookup that names everybody else.
 */
function useVoiceRosters(
  serverId: string,
  detail: ServerDetail | undefined,
  self: VoiceSelf,
) {
  const { social } = useServices();
  const voiceIds = useMemo(
    () =>
      (detail?.channels ?? [])
        .filter((item) => item.kind === 'voice')
        .map((item) => item.id),
    [detail],
  );
  const { channels } = useVoicePresence(
    serverId,
    voiceIds,
    social?.voicePresence,
  );
  const userId = useAuthSession().session?.identity.userId;
  const { name, avatarUrl } = self;
  return useMemo(() => {
    const own = userId ? { userId, name, avatarUrl } : undefined;
    return Object.fromEntries(
      Object.entries(channels).map(([id, state]) => [id, withSelf(state, own)]),
    );
  }, [channels, userId, name, avatarUrl]);
}

/** Live navigation, unread state and the menu context for one server. */
function useServerModel(
  { server, onChannels, focusChannelId, self }: ServerWorkspaceProps,
  openDialog: (dialog: ServerDialog) => void,
) {
  const { servers } = useServices();
  const detail = useServerDetail(server.id, servers);
  const session = useNotificationSession();
  const snapshot = session.snapshots[server.id];
  const mutes = useNotificationMutes(server.id);
  const reorder = useReorderNavigation(detail.data, detail.retry, servers);
  const [channelId, setChannelId] = useState(focusChannelId);
  useEffect(() => {
    if (focusChannelId) setChannelId(focusChannelId);
  }, [focusChannelId]);
  useActionToastMessage(reorder.error || mutes.error || session.markAllError);

  const rosters = useVoiceRosters(server.id, detail.data, self);
  const categories = useMemo(
    () =>
      detail.data
        ? withVoices(groupChannels(detail.data, snapshot), rosters)
        : [],
    [detail.data, snapshot, rosters],
  );
  const channels = useMemo(() => flatChannels(categories), [categories]);
  useChannelKeys(channels, channelId, setChannelId);
  useEffect(() => onChannels(channels, setChannelId), [channels, onChannels]);

  const context: MenuContext | undefined = detail.data && {
    detail: detail.data,
    categories,
    snapshot,
    mutes,
    openDialog,
    reorder: (move) => void reorder.reorder(move),
    markAllRead: () => void session.markAll(),
  };
  return {
    detail,
    categories,
    context,
    rosters,
    channelId,
    setChannelId,
    channel: detail.data?.channels.find((item) => item.id === channelId),
    title: detail.data?.name ?? server.name,
    self,
  };
}

type Model = ReturnType<typeof useServerModel>;

/** The selected text channel, or an explanation of what to do next. */
function MainColumn({ model }: { model: Model }) {
  const { detail, channel, title } = model;
  return detail.data && channel?.kind === 'text' ? (
    <Conversation
      key={channel.id}
      server={detail.data}
      channel={channel}
      onRefreshNavigation={detail.retry}
    />
  ) : detail.data && channel ? (
    <VoiceRoomPanel
      serverId={detail.data.id}
      channel={channel}
      presence={model.rosters[channel.id]}
      self={model.self}
    />
  ) : (
    <Intro channel={channel} title={title} />
  );
}

type SidebarProps = {
  model: Model;
  open: OpenFn;
  setDialog: (dialog: ServerDialog) => void;
};

function Sidebar({ model, open, setDialog }: SidebarProps) {
  const { context, title } = model;
  return (
    <ChannelList
      title={title}
      categories={model.categories}
      status={SidebarStatus({ detail: model.detail })}
      selected={model.channelId}
      onSelect={model.setChannelId}
      {...(context ? sidebarActions(context, title, open, setDialog) : {})}
    />
  );
}

/**
 * Which side panel is showing. Search is opened for the moment and forgotten;
 * the people panel is a standing preference that comes back with every text
 * channel where the list can be read, and steps aside while search is open.
 */
function useSidePanel(model: Model) {
  const services = useServices();
  const [searching, setSearching] = useState(false);
  const [wantsPeople, setWantsPeople] = usePeoplePanelPreference();
  const text = model.channel?.kind === 'text' ? model.channel : undefined;
  const people = useChannelPeople(
    model.detail.data?.id ?? '',
    text?.id ?? '',
    services.mentionOptions,
    services.profileNames.readSummaries,
    Boolean(model.detail.data && text),
  );
  const peopleAvailable = people.status !== 'unavailable';
  const kind: SidePanelKind | undefined = searching
    ? 'search'
    : wantsPeople && peopleAvailable
      ? 'people'
      : undefined;
  function toggle(target: SidePanelKind) {
    if (target === 'search') return setSearching((value) => !value);
    setSearching(false);
    setWantsPeople(kind !== 'people');
  }
  return {
    kind,
    people,
    peopleAvailable,
    toggle,
    search: () => setSearching(true),
  };
}

function SidePanel({
  model,
  side,
}: {
  model: Model;
  side: ReturnType<typeof useSidePanel>;
}) {
  if (side.kind === 'people') return <PeoplePanel model={side.people} />;
  return model.detail.data ? (
    <SearchPanel server={model.detail.data} onOpen={model.setChannelId} />
  ) : null;
}

export function ServerWorkspace(props: ServerWorkspaceProps) {
  const { server } = props;
  const [dialog, setDialog] = useState<ServerDialog>();
  const [menu, setMenu] = useState<OpenMenu>();
  const model = useServerModel(props, setDialog);
  const side = useSidePanel(model);
  useSearchKey(side.search);
  const { detail, channel, title } = model;
  const open: OpenFn = (label, anchor, items) =>
    setMenu({ label, anchor, items });
  const changed = () => (setDialog(undefined), detail.retry());

  return (
    <>
      <Shell
        rail={props.rail}
        dock={props.dock}
        sidebar={<Sidebar model={model} open={open} setDialog={setDialog} />}
        topBar={
          <TopBar
            channel={channel}
            title={title}
            panel={side.kind}
            peopleAvailable={side.peopleAvailable}
            onToggle={side.toggle}
          />
        }
        panel={side.kind ? <SidePanel model={model} side={side} /> : undefined}
      >
        <MainColumn model={model} />
      </Shell>
      <ServerOverlays
        menu={menu}
        dialog={dialog}
        server={server}
        onCloseMenu={() => setMenu(undefined)}
        onCloseDialog={() => setDialog(undefined)}
        onChanged={changed}
        onRefresh={detail.retry}
        onLeft={() => props.onLeft(server.id)}
      />
    </>
  );
}
