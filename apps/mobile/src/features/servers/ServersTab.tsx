import {
  useActionToasts,
  useNotificationSession,
  useOwnershipTransferOfferServers,
  useServerDetail,
  useServerList,
  useServerUnreadSnapshots,
  useVoicePresence,
  useVoiceRoomOwner,
  type ServerSummary,
} from '@discordia/shared';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { Skeleton } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import {
  redeemInvitation,
  serversAdapter,
  voicePresenceAdapter,
} from '../../platform/services';
import { gatewaySession } from '../../platform/session';
import { useForeground } from '../../platform/useForeground';
import { ServerRail } from '../../shell/Drawer';
import type { ChannelTarget } from '../../shell/navigation';
import { PaneDeck } from '../../shell/PaneDeck';
import type { Pane } from '../../shell/paneMath';
import { Conversation } from '../messages/Conversation';

import { rememberVoiceChannel } from '../voice/useSpeaking';
import { VoiceRoomPane } from '../voice/VoiceRoomPane';
import {
  ChannelPane,
  MembersPlaceholder,
  Notice,
  TopBar,
  type NavigationView,
  type VoiceRosters,
} from './ServerPanes';
import { ServerAdmin, type AdminTarget } from '../admin/ServerAdmin';
import { RightPane } from './RightPane';
import { ServerSheets, type SheetState } from './ServerSheets';
import { serverBadge } from './unreadModel';

/**
 * Read the selected server's navigation. It is a component rather than a hook
 * call in the tab because the read needs a real server id: with no server
 * selected the tab renders its frame without mounting this at all.
 */
function WithNavigation({
  serverId,
  children,
}: {
  serverId: string;
  children: (view: NavigationView) => ReactNode;
}) {
  const active = useForeground();
  return children(useServerDetail(serverId, serversAdapter, { active }));
}

/** Placeholder icons while the first page of servers is loading. */
function RailSkeleton() {
  const { colors, layout, spacing } = useTheme();
  return (
    <View
      style={{
        width: layout.railWidth + spacing.sm,
        alignItems: 'center',
        gap: spacing.sm,
        paddingVertical: spacing.sm,
        backgroundColor: colors.surface0,
      }}>
      {[0, 1, 2].map(key => (
        <Skeleton key={key} width={44} height={44} />
      ))}
    </View>
  );
}

/** Selection that survives list changes: falls back to the first server. */
function useSelectedServer(servers: readonly ServerSummary[]) {
  const [chosen, setChosen] = useState<string>();
  const [channel, setChannelState] = useState<string>();
  const setChannel = useCallback((id: string | undefined) => setChannelState(id), []);
  const selected = servers.some(server => server.id === chosen) ? chosen : servers[0]?.id;
  function select(id: string) {
    setChosen(id);
    setChannel(undefined);
  }
  return { selected, select, channel, setChannel };
}

/** Open the join sheet once for each invitation link the app is opened with. */
function useInvitationLink(token: string | undefined, open: (state: SheetState) => void) {
  const handled = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!token || handled.current === token) return;
    handled.current = token;
    open({ kind: 'join', token });
  }, [open, token]);
}

type FrameProps = {
  active: boolean;
  list: ReturnType<typeof useServerList>;
  selection: ReturnType<typeof useSelectedServer>;
  view?: NavigationView;
  /** Who is in each voice channel of the selected server. */
  voice?: VoiceRosters;
  sheet?: SheetState;
  onSheet: (state?: SheetState) => void;
  /** A channel another tab asked to open; cleared once applied or refused. */
  target?: ChannelTarget;
  onTargetDone: () => void;
};

function DrawerTitle({ text, stale }: { text: string; stale?: boolean }) {
  const { colors, spacing, fontSize } = useTheme();
  return (
    <Text
      accessibilityRole="header"
      numberOfLines={1}
      style={{
        color: colors.textStrong,
        fontSize: fontSize('title'),
        fontWeight: '800',
        padding: spacing.md,
      }}>
      {text}
      {stale ? ' · actualizando…' : ''}
    </Text>
  );
}

type RailProps = Pick<FrameProps, 'list' | 'selection' | 'onSheet'> & {
  snapshots: ReturnType<typeof useServerUnreadSnapshots>['snapshots'];
};

/** The server rail with unread badges, or placeholders on the first load. */
function Rail({ list, selection, snapshots, onSheet }: RailProps) {
  const { selected } = selection;
  return list.data.length === 0 && list.loading ? (
    <RailSkeleton />
  ) : (
    <ServerRail
      servers={list.data.map(item => ({
        ...item,
        ...serverBadge(snapshots[item.id]),
      }))}
      selected={selected}
      onSelect={selection.select}
      onActions={serverId => onSheet({ kind: 'server', serverId })}
      onAdd={() => onSheet({ kind: 'add' })}
      onEndReached={() => void list.loadMore()}
    />
  );
}

function LeftDrawer({ list, selection, view, voice, onSheet }: FrameProps) {
  const { colors } = useTheme();
  const { snapshots } = useServerUnreadSnapshots(list.data.map(item => item.id));
  const { selected, channel } = selection;
  return (
    <View style={styles.drawer}>
      <Rail list={list} selection={selection} snapshots={snapshots} onSheet={onSheet} />
      <View style={{ flex: 1, backgroundColor: colors.surface1 }}>
        <DrawerTitle
          text={list.data.find(item => item.id === selected)?.name ?? 'Servidores'}
          stale={view?.stale}
        />
        {list.data.length === 0 && list.error ? (
          <Notice text={list.error} action="Reintentar" onAction={list.retry} />
        ) : (
          <ChannelPane
            view={list.loading && !selected ? LOADING : view}
            snapshot={selected ? snapshots[selected] : undefined}
            voice={voice}
            selected={channel}
            onSelect={selection.setChannel}
            onActions={channelId =>
              selected && onSheet({ kind: 'channel', serverId: selected, channelId })
            }
            onAddChannel={groupId =>
              selected &&
              onSheet({
                kind: 'create-channel',
                serverId: selected,
                categoryId: groupId ?? undefined,
              })
            }
            onAddServer={() => onSheet({ kind: 'add' })}
          />
        )}
      </View>
    </View>
  );
}

const LOADING: NavigationView = {
  loading: true,
  error: '',
  stale: false,
  accessDenied: false,
  retry: () => undefined,
};

type CenterProps = {
  view?: NavigationView;
  channelId?: string;
  voice?: VoiceRosters;
};

/**
 * The centre pane: a text channel's conversation, or an explanation when no
 * channel is open, or the room of a voice channel.
 */
function Center({ view, channelId, voice }: CenterProps) {
  const detail = view?.data;
  const channel = detail?.channels.find(item => item.id === channelId);
  if (!detail || !channel) {
    return <Notice text="Deslizá hacia la derecha y elegí un canal." />;
  }
  if (channel.kind === 'voice') {
    return (
      <VoiceRoomPane
        serverId={detail.id}
        channel={channel}
        presence={voice?.[channel.id]}
      />
    );
  }
  return (
    <Conversation
      key={channel.id}
      detail={detail}
      channel={channel}
      onRefreshNavigation={view.retry}
    />
  );
}

/**
 * Close a conversation whose channel disappeared from navigation (deleted, or
 * the member lost access): the selection is cleared, the drawer comes back and
 * a notice says why, instead of leaving a dead conversation on screen.
 */
function useChannelRevocation(
  view: NavigationView | undefined,
  selection: ReturnType<typeof useSelectedServer>,
  showDrawer: () => void,
) {
  const publish = useActionToasts()?.publish;
  const { channel, setChannel } = selection;
  const channels = view?.data?.channels;
  const gone = Boolean(
    channel && channels && !channels.some(item => item.id === channel),
  );
  useEffect(() => {
    if (!gone) return;
    setChannel(undefined);
    showDrawer();
    publish?.('Ese canal ya no está disponible.', 'error', 'channel-revoked');
  }, [gone, publish, setChannel, showDrawer]);
}

/** Which administration screen is open over the tab, if any. */
function useAdminTarget() {
  const [target, setTarget] = useState<AdminTarget>();
  return {
    target,
    close: () => setTarget(undefined),
    openSettings: (serverId: string) => setTarget({ kind: 'settings', serverId }),
    openChannel: (serverId: string, channelId: string) =>
      setTarget({ kind: 'channel-permissions', serverId, channelId }),
  };
}

/**
 * The sheet host wired to this tab: what happens after a server is created,
 * joined or left, and after a channel write is confirmed.
 */
function FrameSheets({ active, list, selection, view, sheet, onSheet }: FrameProps) {
  const publish = useActionToasts()?.publish;
  const { removeScopes } = useNotificationSession();
  const unread = useServerUnreadSnapshots(list.data.map(server => server.id));
  const admin = useAdminTarget();
  const closeAdmin = admin.close;
  useEffect(() => {
    // Switching tabs hides this view with display:none, which does not close a native Modal.
    if (!active) closeAdmin();
  }, [active, closeAdmin]);
  function openSettings(serverId: string) {
    if (selection.selected !== serverId) selection.select(serverId);
    admin.openSettings(serverId);
  }
  function arrive(serverId: string, notice: string) {
    list.retry();
    selection.select(serverId);
    publish?.(notice);
    onSheet(undefined);
  }
  function forget(serverId: string) {
    list.remove(serverId);
    removeScopes([serverId]);
  }
  function leave(serverId: string) {
    forget(serverId);
    publish?.('Saliste del servidor.');
    onSheet(undefined);
  }
  return (
    <>
      <ServerSheets
        state={sheet}
        onChange={onSheet}
        adapter={serversAdapter}
        redeem={redeemInvitation}
        servers={list.data}
        detail={view?.data}
        onServerCreated={created => arrive(created.id, 'Servidor creado.')}
        onJoined={serverId => arrive(serverId, 'Te uniste al servidor.')}
        onLeft={leave}
        onNavigationChanged={() => view?.retry()}
        onMarkAllRead={() => void unread.markAll()}
        onOpenSettings={openSettings}
        onOpenChannelPermissions={admin.openChannel}
      />
      <ServerAdmin
        // Keyed so the section stack starts at the list on every opening.
        key={admin.target ? `${admin.target.kind}:${admin.target.serverId}` : 'closed'}
        target={active ? admin.target : undefined}
        detail={view?.data}
        onClose={admin.close}
        onNavigationChanged={() => view?.retry()}
        onGone={forget}
      />
    </>
  );
}

/**
 * Apply a channel requested from outside the tab (a notification or a push).
 * The server is selected first; the channel is opened by the frame mounted for
 * that server. A server the user no longer belongs to is refused with a notice.
 */
function useChannelTarget(props: FrameProps, openChannel: (id: string) => void) {
  const publish = useActionToasts()?.publish;
  const { target, onTargetDone, list, selection } = props;
  useEffect(() => {
    if (!target || list.loading) return;
    if (!list.data.some(server => server.id === target.serverId)) {
      publish?.('Ese servidor ya no está disponible.', 'error', 'target-revoked');
      onTargetDone();
    } else if (selection.selected !== target.serverId) {
      selection.select(target.serverId);
    } else {
      openChannel(target.channelId);
      onTargetDone();
    }
    // The selection object is rebuilt each render; its fields are the inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, list.loading, list.data, selection.selected]);
}

function channelIcon(channel: { kind: string } | undefined) {
  if (!channel) return undefined;
  return channel.kind === 'voice' ? 'volume' : 'hash';
}

/**
 * Watch who is in the selected server's voice channels. The watch follows the
 * visible navigation and pauses in the background; rooms the member may not
 * see simply report as unavailable.
 */
function WithVoice({
  view,
  children,
}: {
  view: NavigationView;
  children: (voice: VoiceRosters) => ReactNode;
}) {
  const active = useForeground();
  const detail = view.data;
  const ids = (detail?.channels ?? [])
    .filter(channel => channel.kind === 'voice')
    .map(channel => channel.id);
  const presence = useVoicePresence(
    detail?.id ?? '',
    ids,
    voicePresenceAdapter,
    gatewaySession.refresh,
    active && Boolean(detail),
  );
  return children(presence.channels);
}

/**
 * Tapping a voice channel joins it, as tapping a text channel opens it. The
 * returned function ignores any other channel.
 */
function useVoiceJoin(view: NavigationView | undefined) {
  const owner = useVoiceRoomOwner();
  const detail = view?.data;
  return (channelId: string) => {
    const picked = detail?.channels.find(item => item.id === channelId);
    if (!detail || picked?.kind !== 'voice') return;
    rememberVoiceChannel(picked.id, picked.name);
    owner?.join(detail.id, picked.id);
  };
}

/** The three-pane deck for the servers tab plus its single sheet host. */
function Frame(props: FrameProps) {
  const { list, selection, view, voice } = props;
  const [pane, setPane] = useState<Pane>('left');
  const server = list.data.find(item => item.id === selection.selected);
  const channel = view?.data?.channels.find(item => item.id === selection.channel);
  const showDrawer = useCallback(() => setPane('left'), []);
  const joinVoice = useVoiceJoin(view);
  useChannelRevocation(view, selection, showDrawer);

  function selectChannel(id: string | undefined) {
    selection.setChannel(id);
    if (!id) return;
    setPane('center');
    joinVoice(id);
  }
  useChannelTarget(props, selectChannel);

  return (
    <>
      <PaneDeck
        pane={pane}
        onPaneChange={setPane}
        left={
          <LeftDrawer
            {...props}
            selection={{ ...selection, setChannel: selectChannel }}
          />
        }
        center={
          <>
            <TopBar
              title={channel?.name ?? server?.name ?? 'Servidores'}
              icon={channelIcon(channel)}
              subtitle={channel?.topic ?? (channel ? server?.name : undefined)}
              onOpen={setPane}
            />
            <Center view={view} channelId={selection.channel} voice={voice} />
          </>
        }
        right={
          view?.data ? (
            <RightPane
              detail={view.data}
              channel={channel}
              onOpenChannel={selectChannel}
            />
          ) : (
            <MembersPlaceholder />
          )
        }
      />
      <FrameSheets {...props} />
    </>
  );
}

/**
 * The "Servidores" tab: server rail and channels in the left drawer, the
 * conversation in the centre and channel people plus search on the right.
 * Server list, navigation and unread state come from the shared hooks; this
 * component only holds what is selected and which sheet is open.
 */
export function ServersTab({
  active = true,
  invitationToken,
  target,
}: {
  active?: boolean;
  invitationToken?: string;
  target?: ChannelTarget;
}) {
  const list = useServerList(serversAdapter);
  useOwnershipTransferOfferServers(list.data);
  const selection = useSelectedServer(list.data);
  const [sheet, setSheet] = useState<SheetState>();
  useInvitationLink(invitationToken, setSheet);
  // Each request is applied once, even though the prop keeps its last value.
  const [done, setDone] = useState<number>();
  const frame = {
    active,
    list,
    selection,
    sheet,
    onSheet: setSheet,
    target: target && target.nonce !== done ? target : undefined,
    onTargetDone: () => setDone(target?.nonce),
  };
  if (!selection.selected) return <Frame {...frame} />;
  return (
    <WithNavigation key={selection.selected} serverId={selection.selected}>
      {view => (
        <WithVoice view={view}>
          {voice => <Frame {...frame} view={view} voice={voice} />}
        </WithVoice>
      )}
    </WithNavigation>
  );
}

const styles = StyleSheet.create({
  drawer: { flex: 1, flexDirection: 'row' },
});
