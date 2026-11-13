import { ActivityTextInput as TextInput } from '../../components/ui/ActivityTextInput';
import { ForbiddenWordsPanel } from './ForbiddenWordsPanel';
import { CustomEmojisPanel } from './CustomEmojisPanel';
import { NotificationMutes } from './NotificationMutes';
import {
  useActionToasts,
  useRoleCatalog,
  useServerActivity,
  useCreateServer,
  useServerList,
  useServerDetail,
  useServerUnreadSnapshots,
  useVoicePresence,
  type MentionOption,
  type VoicePresenceAdapter,
  type RefreshSessionHandler,
  type RolesAdapter,
  type RoleMembersAdapter,
  type MemberRolesAdapter,
  type ProfileNamesReader,
  type ProfileSummariesReader,
  serverInitials,
  type ChannelMessagesAdapter,
  hasPendingChannelMention,
  type ServerDetail,
  type ServerSummary,
  type ServerUnreadSnapshot,
  type UnreadAdapter,
  type OwnershipTransfersAdapter,
  type MessageSearchReader,
} from '@discordia/shared';
import { ActionToast } from '../../components/ui/ActionToast';
import { ServerMetricsPanel } from './ServerMetricsPanel';
import { OwnServerRoles } from './OwnServerRoles';
import { DashboardReveal } from './DashboardReveal';
import { LeaveServer } from './LeaveServer';
import { ServerManagement, type ManagementSection } from './ServerManagement';
import { ServerDeletionAction } from './ServerDeletion';
import { ServerSettingsPanel } from './ServerSettingsPanel';
import { ServerBanner } from './ServerBanner';
import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useRefreshAfterFirstFocus } from './useRefreshAfterFirstFocus';
import { randomUUID } from 'expo-crypto';
import {
  ActivityIndicator,
  AccessibilityInfo,
  findNodeHandle,
  FlatList,
  Image,
  ScrollView,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';

import { KeyboardAwareScrollView } from '../../components/ui/KeyboardAwareScrollView';
import { mobileServersAdapter } from '../../core/mobileServersAdapter';
import { MobileChannelEntry, UnreadBadge } from './MobileChannelEntry';
import { useVoicePresenceVisibility } from './useVoicePresenceVisibility';
import { useMobileServerIconPicker } from '../../core/mobileServerIconPicker';
import { MessageSearchEntry } from '../messages/MessageSearch';
import { ChannelConversation } from '../messages/ChannelConversation';
import { VoiceChannel } from '../voice/VoiceChannel';
import { admin } from './AdministrationUI';
import { Icon, IconButton } from '../../components/ui/Icon';
import { Sheet } from '../../components/ui/Sheet';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { ChannelManagementBoard } from './ChannelManagementBoard';
import { InvitationsPanel } from './InvitationsPanel';
import { RolesPanel } from './RolesPanel';
import { MemberRolesPanel } from './MemberRolesPanel';
import { ModerationPanel } from './ModerationPanel';
import { ReadFeedback, ServerButton } from './ServerControls';
import { styles } from './styles';
import { mobileRolesAdapter } from '../../core/mobileRolesAdapter';
import { getMobileProfileNamesReader } from '../../core/mobileProfileNamesReader';
import { getMobileModerationAdapter } from '../../core/mobileModerationAdapter';
import { OwnershipTransferPanel } from './OwnershipTransferPanel';

function CommunityWelcome({ create }: { create: () => void }) {
  return (
    <DashboardReveal stage={120} ordinaryEntrance style={styles.communityWelcome}>
      <DashboardReveal
        stage={120}
        pointerEvents="none"
        importantForAccessibility="no-hide-descendants"
        style={styles.welcomeArt}>
        <View style={styles.welcomeOrbit} />
        <View style={styles.welcomeBubble} />
      </DashboardReveal>
      <DashboardReveal stage={260} style={styles.welcomeHeading}>
        <Text accessibilityRole="header" style={styles.welcomeTitle}>
          Mis servidores
        </Text>
      </DashboardReveal>
      <DashboardReveal stage={420}>
        <ServerButton title="Crear servidor" primary onPress={create} />
      </DashboardReveal>
    </DashboardReveal>
  );
}

type ServerListProps = {
  create: () => void;
  open: (id: string) => void;
  unreadAdapter?: UnreadAdapter;
};

export function ServerList(
  props: ServerListProps & {
    state?: ReturnType<typeof useServerList>;
    unread?: ReturnType<typeof useServerUnreadSnapshots>;
  },
) {
  if (props.state && props.unread)
    return <ServerListContent {...props} state={props.state} unread={props.unread} />;
  return <StandaloneServerList {...props} />;
}

function StandaloneServerList(props: ServerListProps) {
  const state = useServerList(mobileServersAdapter);
  const unread = useServerUnreadSnapshots(
    state.data.map(server => server.id),
    props.unreadAdapter,
  );
  useRefreshAfterFirstFocus(state.retry);
  return <ServerListContent {...props} state={state} unread={unread} />;
}

function ServerListContent({
  create,
  open,
  unreadAdapter,
  state,
  unread,
}: ServerListProps & {
  state: ReturnType<typeof useServerList>;
  unread: ReturnType<typeof useServerUnreadSnapshots>;
}) {
  return (
    <FlatList
      contentContainerStyle={styles.content}
      data={state.data ?? []}
      keyExtractor={item => item.id}
      ListHeaderComponent={
        <View style={{ gap: 16 }}>
          <CommunityWelcome create={create} />
          <DashboardReveal stage={420}>
            <ReadFeedback {...state} />
            <UnreadFeedback
              {...unread}
              active={Boolean(unreadAdapter && state.data.length)}
            />
            {Boolean(unreadAdapter?.markAll) && Boolean(state.data.length) && (
              <MarkAllRead {...unread} />
            )}
          </DashboardReveal>
        </View>
      }
      ListEmptyComponent={
        !state.loading && !state.error ? (
          <DashboardReveal stage={420} style={styles.empty}>
            <Text accessibilityRole="header" style={styles.subtitle}>
              Tu comunidad empieza acá
            </Text>
            <Text style={styles.text}>
              Todavía no tenés servidores. Creá el primero y dale un lugar a tus
              conversaciones.
            </Text>
          </DashboardReveal>
        ) : null
      }
      renderItem={({ item }) => (
        <ServerCard server={item} open={open} unread={unread.snapshots[item.id]} />
      )}
      ListFooterComponent={
        state.nextCursor && !state.loading ? (
          <ServerButton
            title={state.loadingMore ? 'Cargando…' : 'Cargar más servidores'}
            disabled={state.loadingMore}
            onPress={() => void state.loadMore()}
          />
        ) : null
      }
    />
  );
}

export function CreateServer({
  cancel,
  created,
}: {
  cancel: () => void;
  created: (server: ServerSummary) => void;
}) {
  const publish = useActionToasts()?.publish;
  const form = useCreateServer(
    server => {
      publish?.('Servidor creado correctamente.');
      created(server);
    },
    mobileServersAdapter,
    randomUUID,
  );
  const picker = useMobileServerIconPicker(form);

  return (
    <Sheet title="Crear servidor" close={cancel} locked={form.busy || picker.choosing}>
      <View style={admin.row}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Elegir imagen del servidor"
          disabled={form.busy || form.uncertain || picker.choosing}
          onPress={() => void picker.choose()}>
          <ServerIcon
            key={form.icon?.kind === 'native' ? form.icon.uri : 'server-preview'}
            name={form.name}
            uri={form.icon?.kind === 'native' ? form.icon.uri : undefined}
            containerStyle={styles.preview}
            textStyle={styles.initials}
          />
          <View
            style={{
              position: 'absolute',
              right: -2,
              bottom: -2,
              backgroundColor: '#282945',
              borderRadius: 12,
              padding: 4,
            }}>
            <Icon name="edit" size={18} />
          </View>
        </Pressable>
        <View style={admin.grow}>
          <Text style={styles.text}>Un espacio para tu comunidad.</Text>
          <Text style={styles.hint}>JPEG, PNG o WebP · Hasta 5 MiB</Text>
        </View>
      </View>
      {(form.icon || form.iconError) && (
        <ServerButton
          title={form.icon ? 'Quitar imagen' : 'Descartar selección'}
          disabled={form.busy || form.uncertain || picker.choosing}
          onPress={() => {
            form.setIcon(undefined);
            picker.clearError();
          }}
        />
      )}
      {Boolean(picker.error || form.iconError) && (
        <Text accessibilityRole="alert" style={styles.error}>
          {picker.error || form.iconError}
        </Text>
      )}
      <ServerNameField form={form} />
      {Boolean(form.error) && (
        <Text accessibilityRole="alert" style={styles.error}>
          {form.error}
        </Text>
      )}
      <View style={styles.formActions}>
        <ServerButton
          title="Cancelar"
          disabled={form.busy || picker.choosing}
          onPress={cancel}
        />
        <ServerButton
          title={
            form.busy
              ? 'Creando…'
              : form.uncertain
                ? 'Reintentar creación'
                : 'Crear servidor'
          }
          primary
          disabled={form.busy || picker.choosing}
          onPress={() => void form.submit()}
        />
      </View>
    </Sheet>
  );
}

type ServerDetailsProps = {
  departed?: () => void;
  unavailable?: (id: string, reason?: string) => void;
  id: string;
  navigationExpanded?: boolean;
  back: () => void;
  openChannel: (channelId: string) => void;
  rolesAdapter?: RolesAdapter & RoleMembersAdapter;
  memberRolesAdapter?: RolesAdapter & MemberRolesAdapter;
  profileNamesReader?: ProfileNamesReader;
  ownershipTransfersAdapter?: OwnershipTransfersAdapter;
  messageSearchReader?: MessageSearchReader;
  unreadAdapter?: UnreadAdapter;
  voicePresenceAdapter?: VoicePresenceAdapter;
  refreshSession?: RefreshSessionHandler;
};

function useServerDetailsWorkspace(props: ServerDetailsProps) {
  const { id, unavailable } = props;
  const navigationVisible = useVoicePresenceVisibility(
    Boolean(mobileServersAdapter.navigationLive),
  );
  const state = useServerDetail(props.id, mobileServersAdapter, {
    active: navigationVisible,
  });
  // Hidden stack frames retain denial; discovery refreshes must not repeat it.
  const withdraw = useEffectEvent((reason?: string) => unavailable?.(id, reason));
  useEffect(() => {
    if (state.accessDenied) withdraw(state.unavailableReason);
  }, [id, state.accessDenied, state.unavailableReason]);
  const unread = useServerUnreadSnapshots([props.id], props.unreadAdapter);
  const [section, select] = useState<ManagementSection>();
  const [deletedIds, setDeletedIds] = useState<readonly string[]>([]);
  const visible = useVoicePresenceVisibility(Boolean(props.voicePresenceAdapter));
  const presence = useVoicePresence(
    props.id,
    state.data && !state.error
      ? state.data.channels
          .filter(channel => channel.kind === 'voice' && !deletedIds.includes(channel.id))
          .map(channel => channel.id)
      : [],
    props.voicePresenceAdapter,
    props.refreshSession,
    visible,
  );
  useRefreshAfterFirstFocus(state.retry);
  return { state, unread, section, select, deletedIds, setDeletedIds, presence };
}

export function ServerDetails(props: ServerDetailsProps) {
  const model = useServerDetailsWorkspace(props);
  const { state, unread, section, select, deletedIds, presence } = model;
  const activityVisible = useVoicePresenceVisibility(
    Boolean(mobileServersAdapter.metrics),
  );
  const observeActivity = useServerActivity(
    props.id,
    mobileServersAdapter.metrics,
    activityVisible,
    !!state.data && !state.error,
  );
  const [showOwnershipTransfer, setShowOwnershipTransfer] = useState(false);
  const ownershipEntry = useRef<View>(null);
  function closeOwnershipTransfer() {
    setShowOwnershipTransfer(false);
    const handle = findNodeHandle(ownershipEntry.current);
    if (handle !== null) AccessibilityInfo.setAccessibilityFocus(handle);
  }
  return (
    <View style={{ flex: 1 }} onTouchStart={observeActivity}>
      <ReadFeedback {...state} />
      {state.data && (
        <>
          <View
            style={[{ flex: 1 }, section && { display: 'none' }]}
            importantForAccessibility={section ? 'no-hide-descendants' : 'auto'}>
            <KeyboardAwareScrollView
              contentContainerStyle={[styles.content, { padding: 12 }]}>
              <ServerBanner url={state.data.bannerUrl} />
              {props.messageSearchReader && (
                <MessageSearchEntry
                  server={state.data}
                  reader={props.messageSearchReader}
                  membersAdapter={props.memberRolesAdapter ?? mobileRolesAdapter}
                  namesReader={props.profileNamesReader ?? getMobileProfileNamesReader()}
                  refreshSession={props.refreshSession}
                />
              )}
              <ServerDetailHeading
                {...props}
                server={state.data}
                unread={unread}
                select={select}
              />

              {mobileServersAdapter.membership && (
                <OwnServerRoles
                  serverId={props.id}
                  membership={mobileServersAdapter.membership}
                  adapter={props.memberRolesAdapter ?? mobileRolesAdapter}
                />
              )}
              <ServerChannelNavigation
                server={state.data}
                stale={state.stale}
                deletedIds={deletedIds}
                presence={presence}
                unread={unread.snapshots[props.id]}
                open={props.openChannel}
                voicePresenceAdapter={props.voicePresenceAdapter}
              />
              <View
                style={{
                  marginTop: 24,
                  paddingTop: 16,
                  borderTopWidth: 1,
                  borderColor: '#2C3044',
                }}>
                {mobileServersAdapter.membership && props.departed && (
                  <LeaveServer
                    server={state.data}
                    adapter={mobileServersAdapter.membership}
                    departed={props.departed}
                  />
                )}
              </View>
            </KeyboardAwareScrollView>
          </View>
          <ServerAdministration
            {...props}
            model={model}
            server={state.data}
            ownershipTransfer={
              props.ownershipTransfersAdapter && (
                <Pressable
                  ref={ownershipEntry}
                  accessibilityRole="button"
                  accessibilityLabel="Transferir propiedad"
                  onPress={() => setShowOwnershipTransfer(true)}
                  style={styles.button}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Icon name="user" />
                    <Text style={styles.buttonText}>Transferir propiedad</Text>
                  </View>
                </Pressable>
              )
            }
          />
          {props.ownershipTransfersAdapter && showOwnershipTransfer && (
            <OwnershipTransferPanel
              serverId={state.data.id}
              ownerMembershipId={state.data.ownerMembershipId}
              adapter={props.ownershipTransfersAdapter}
              membersAdapter={props.memberRolesAdapter ?? mobileRolesAdapter}
              profileNamesReader={
                props.profileNamesReader ?? getMobileProfileNamesReader()
              }
              refreshServer={async () => state.retry()}
              onClose={closeOwnershipTransfer}
            />
          )}
        </>
      )}
    </View>
  );
}

function ServerAdministration({
  model,
  server,
  ownershipTransfer,
  ...props
}: ServerDetailsProps & {
  ownershipTransfer?: ReactNode;
  model: ReturnType<typeof useServerDetailsWorkspace>;
  server: ServerDetail;
}) {
  const { state, section, select, deletedIds, setDeletedIds } = model;
  return (
    <ServerManagement
      deletion={<ServerDeletionAction serverId={server.id} />}
      ownershipTransfer={ownershipTransfer}
      canManageSettings={server.canManageServerSettings === true}
      canViewMetrics={server.canViewMetrics === true}
      metrics={
        <ServerMetricsPanel
          id={server.id}
          adapter={mobileServersAdapter.metrics}
          active={section === 'metrics' && server.canViewMetrics === true}
        />
      }
      general={
        <ServerSettingsPanel
          server={server}
          adapter={mobileServersAdapter}
          active={section === 'general'}
        />
      }
      emojis={
        <CustomEmojisPanel
          serverId={server.id}
          adapter={mobileServersAdapter}
          active={section === 'emojis'}
        />
      }
      notifications={<NotificationMutes key={server.id} server={server} />}
      serverName={server.name}
      backEnabled={!props.navigationExpanded}
      active={section}
      select={select}
      channels={
        <ChannelManagementBoard
          server={{
            ...server,
            channels: server.channels.filter(channel => !deletedIds.includes(channel.id)),
          }}
          stale={state.stale}
          refresh={state.retry}
          open={props.openChannel}
          deleted={id => setDeletedIds(ids => [...ids, id])}
        />
      }
      roles={
        <RolesPanel
          serverId={props.id}
          adapter={props.rolesAdapter ?? mobileRolesAdapter}
          assignmentsAdapter={props.memberRolesAdapter ?? mobileRolesAdapter}
          membershipAdapter={mobileServersAdapter.membership}
          namesReader={props.profileNamesReader ?? getMobileProfileNamesReader()}
        />
      }
      members={
        <MemberRolesPanel
          serverId={props.id}
          adapter={props.memberRolesAdapter ?? mobileRolesAdapter}
          profileNamesReader={props.profileNamesReader ?? getMobileProfileNamesReader()}
          onClose={() => select(undefined)}
        />
      }
      invitations={<InvitationsPanel serverId={props.id} />}
      moderation={
        <>
          <ForbiddenWordsPanel
            serverId={server.id}
            adapter={mobileServersAdapter}
            allowed={
              (server.canManageForbiddenWords ?? server.canManageServerSettings) ===
                true && !state.error
            }
            active={section === 'moderation'}
          />
          <ModerationPanel
            serverId={props.id}
            enabled={server.canBanMembers === true && !state.error}
            refreshNavigation={state.retry}
          />
        </>
      }
    />
  );
}

function ServerDetailHeading({
  server,
  unread,
  select,
}: ServerDetailsProps & {
  server: ServerDetail;
  unread: ReturnType<typeof useServerUnreadSnapshots>;
  select: (section: ManagementSection) => void;
}) {
  return (
    <View
      style={[
        styles.detailHeader,
        { paddingBottom: 12, borderBottomWidth: 1, borderColor: '#2C3044' },
      ]}>
      <ServerIcon
        key={server.iconUrl ?? server.name}
        name={server.name}
        uri={server.iconUrl}
        containerStyle={styles.detailIcon}
        textStyle={styles.detailIconText}
      />
      <View style={styles.detailIdentity}>
        <Text accessibilityRole="header" style={admin.title}>
          {server.name}
        </Text>
        <Text style={styles.hint}>Canales del servidor</Text>
        <Text style={styles.hint}>Propietario actual: {server.ownerMembershipId}</Text>
        {unread.snapshots[server.id]?.hasUnread && (
          <UnreadBadge
            label="Sin leer"
            accessibilityLabel={`Actividad sin leer en ${server.name}`}
          />
        )}
      </View>
      <IconButton
        icon="settings"
        label="Administrar servidor"
        onPress={() =>
          select(server.canManageServerSettings ? 'general' : 'notifications')
        }
      />
    </View>
  );
}

function ServerChannelNavigation({
  server,
  stale,
  deletedIds,
  presence,
  unread,
  open,
  voicePresenceAdapter,
}: {
  server: ServerDetail;
  stale: boolean;
  deletedIds: readonly string[];
  presence: ReturnType<typeof useVoicePresence>;
  unread?: ServerUnreadSnapshot;
  open: (id: string) => void;
  voicePresenceAdapter?: VoicePresenceAdapter;
}) {
  return (
    <View style={admin.workspace}>
      {presence.pageCount > 1 && (
        <View style={admin.wrap}>
          <ServerButton
            title="Voz anterior"
            disabled={presence.page === 0}
            onPress={() => presence.setPage(presence.page - 1)}
          />
          <ServerButton
            title="Voz siguiente"
            disabled={presence.page + 1 === presence.pageCount}
            onPress={() => presence.setPage(presence.page + 1)}
          />
        </View>
      )}
      {!server.channels.length && !server.categories.length && (
        <Text style={styles.text}>No hay canales disponibles.</Text>
      )}
      {[{ id: null, name: 'General' }, ...server.categories].map(category => (
        <View key={category.id ?? 'general'} style={styles.channelGroup}>
          <Text accessibilityRole="header" style={styles.eyebrow}>
            {category.name}
          </Text>
          {server.channels
            .filter(
              channel =>
                (channel.categoryId ?? null) === category.id &&
                !deletedIds.includes(channel.id) &&
                (channel.kind !== 'voice' || presence.visibleIds.includes(channel.id)),
            )
            .map(channel => (
              <MobileChannelEntry
                key={channel.id}
                channel={channel}
                disabled={stale}
                unread={Boolean(
                  channel.kind === 'text' &&
                  unread?.unreadChannelIds.includes(channel.id),
                )}
                hasMention={Boolean(
                  channel.kind === 'text' && hasPendingChannelMention(unread, channel.id),
                )}
                canManageChannels={false}
                managementDisabled={stale}
                openChannel={open}
                edit={() => undefined}
                move={() => undefined}
                remove={() => undefined}
                presence={presence}
                voicePresenceAdapter={voicePresenceAdapter}
              />
            ))}
        </View>
      ))}
    </View>
  );
}

export function ChannelRoute({
  unavailable,
  serverId,
  channelId,
  topInset,
  messagesAdapter,
  unreadAdapter,
  back,
  messageSearchReader,
  rolesAdapter,
  memberRolesAdapter,
  profileNamesReader,
  profileSummariesReader,
  roles,
  ownAvatarUrl,
  refreshSession,
}: {
  unavailable?: (id: string, reason?: string) => void;
  serverId: string;
  channelId: string;
  topInset?: number;
  messagesAdapter: ChannelMessagesAdapter;
  unreadAdapter?: UnreadAdapter;
  back: () => void;
  messageSearchReader?: MessageSearchReader;
  rolesAdapter?: RolesAdapter;
  memberRolesAdapter?: MemberRolesAdapter;
  profileNamesReader?: ProfileNamesReader;
  profileSummariesReader?: ProfileSummariesReader;
  roles?: readonly MentionOption[];
  ownAvatarUrl?: string | null;
  refreshSession?: RefreshSessionHandler;
}) {
  const active = useVoicePresenceVisibility(Boolean(mobileServersAdapter.navigationLive));
  const state = useServerDetail(serverId, mobileServersAdapter, { active });
  const roleCatalog = useRoleCatalog(serverId, rolesAdapter ?? mobileRolesAdapter);
  const resolvedRoles: readonly MentionOption[] = useMemo(
    () =>
      roles ??
      roleCatalog.roles.map(role => ({
        kind: 'role' as const,
        targetId: role.id,
        name: role.name,
      })),
    [roles, roleCatalog.roles],
  );
  // Use the latest callback without treating parent refreshes as a new denial.
  const withdraw = useEffectEvent((reason?: string) => unavailable?.(serverId, reason));
  useEffect(() => {
    if (state.accessDenied) withdraw(state.unavailableReason);
  }, [serverId, state.accessDenied, state.unavailableReason]);
  const channel = state.data?.channels.find(({ id }) => id === channelId);
  const readingVisible = useVoicePresenceVisibility(
    Boolean(mobileServersAdapter.metrics),
  );
  const observeReading = useServerActivity(
    serverId,
    mobileServersAdapter.metrics,
    readingVisible,
    !!channel && !state.error,
  );

  if (channel?.kind === 'voice') {
    return (
      <>
        <ReadFeedback {...state} />
        <VoiceChannel
          banner={<ServerBanner url={state.data?.bannerUrl} />}
          entryDisabled={state.stale}
          key={`${serverId}/${channelId}`}
          serverId={serverId}
          channelId={channelId}
          channelName={channel.name}
          channelTopic={channel.topic}
          back={back}
        />
      </>
    );
  }

  if (state.data && channel?.kind === 'text') {
    return (
      <>
        <ReadFeedback {...state} />
        <ChannelConversation
          observeReading={observeReading}
          headerAction={
            messageSearchReader && (
              <MessageSearchEntry
                server={state.data}
                reader={messageSearchReader}
                membersAdapter={memberRolesAdapter ?? mobileRolesAdapter}
                namesReader={profileNamesReader ?? getMobileProfileNamesReader()}
                refreshSession={refreshSession}
              />
            )
          }
          banner={<ServerBanner url={state.data.bannerUrl} />}
          topInset={topInset}
          serverName={state.data.name}
          serverId={serverId}
          channelName={channel.name}
          channelTopic={channel.topic}
          channelId={channelId}
          adapter={messagesAdapter}
          canManageMessages={state.data.canManageMessages === true}
          refreshNavigation={state.retry}
          unreadAdapter={unreadAdapter}
          profileNamesReader={profileNamesReader}
          profileSummariesReader={profileSummariesReader}
          moderationAdapter={getMobileModerationAdapter()}
          customEmojisAdapter={mobileServersAdapter.customEmojis}
          roles={resolvedRoles}
          ownAvatarUrl={ownAvatarUrl}
          back={back}
        />
      </>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <ReadFeedback {...state} />
      {state.data && !channel && (
        <View style={styles.errorBox}>
          <Text accessibilityRole="alert" style={styles.error}>
            Este canal no está disponible.
          </Text>
          <ServerButton title="Volver al servidor" onPress={back} />
        </View>
      )}
    </ScrollView>
  );
}

function ServerCard({
  server,
  open,
  unread,
}: {
  server: ServerSummary;
  open: (id: string) => void;
  unread?: ServerUnreadSnapshot;
}) {
  return (
    <DashboardReveal stage={420} ordinaryEntrance style={styles.card}>
      <View style={styles.cover}>
        <View
          pointerEvents="none"
          importantForAccessibility="no-hide-descendants"
          style={styles.coverOrbit}
        />
        <ServerIcon
          key={server.iconUrl ?? server.name}
          name={server.name}
          uri={server.iconUrl}
          containerStyle={styles.communityIcon}
          textStyle={styles.initials}
        />
      </View>
      <View style={styles.cardBody}>
        <Text accessibilityRole="header" style={styles.subtitle}>
          {server.name}
        </Text>
        {unread?.hasUnread ? (
          <UnreadBadge
            label="Actividad sin leer"
            accessibilityLabel={`Actividad sin leer en ${server.name}`}
          />
        ) : null}
        <ServerButton
          title="Abrir servidor"
          accessibilityLabel={`Abrir ${server.name}${
            unread?.hasUnread ? ', actividad sin leer' : ''
          }`}
          onPress={() => open(server.id)}
        />
      </View>
    </DashboardReveal>
  );
}

type UnreadFeedbackProps = Readonly<{
  loading: boolean;
  error: string;
  active: boolean;
  health: ReturnType<typeof useServerUnreadSnapshots>['health'];
}>;

function UnreadFeedback({ loading, error, active, health }: UnreadFeedbackProps) {
  if (!active || (health === 'live' && !error)) return null;
  return (
    <View style={[styles.unreadFeedback, Boolean(error) && styles.errorBox]}>
      <UnreadFeedbackStatus loading={loading} error={error} health={health} />
    </View>
  );
}

function UnreadFeedbackStatus({
  loading,
  error,
  health,
}: Pick<UnreadFeedbackProps, 'loading' | 'error' | 'health'>) {
  return (
    <>
      {loading && health === 'loading' && (
        <View accessibilityLiveRegion="polite" style={styles.unreadFeedback}>
          <ActivityIndicator color="#ABA8FF" />
          <Text style={styles.text}>Actualizando actividad sin leer…</Text>
        </View>
      )}
      {health === 'stale' ? (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          La actividad sin leer está desactualizada. Los indicadores pueden tardar en
          actualizarse.
        </Text>
      ) : null}
      {health === 'recovering' ? (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          Recuperando la actividad sin leer…
        </Text>
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
    </>
  );
}

function MarkAllRead({
  markingAll,
  markAllError,
  markAll,
}: Pick<
  ReturnType<typeof useServerUnreadSnapshots>,
  'markingAll' | 'markAllError' | 'markAll'
>) {
  return (
    <View style={styles.unreadFeedback}>
      <ServerButton
        title={markingAll ? 'Marcando como leído…' : 'Marcar todo como leído'}
        disabled={markingAll}
        onPress={() => void markAll()}
      />
      {Boolean(markAllError) && <ActionToast message={markAllError} />}
    </View>
  );
}

function ServerNameField({ form }: { form: ReturnType<typeof useCreateServer> }) {
  return (
    <>
      <Text nativeID="server-name-label" style={styles.text}>
        Nombre del servidor
      </Text>
      <TextInput
        accessibilityLabel="Nombre del servidor"
        accessibilityLabelledBy="server-name-label"
        accessibilityHint="Hasta 100 caracteres"
        autoFocus
        value={form.name}
        onChangeText={form.setName}
        editable={!form.busy && !form.uncertain}
        placeholder="Por ejemplo, La Taberna de Rol"
        placeholderTextColor="#A6A6B8"
        style={[styles.input, Boolean(form.nameError) && styles.invalid]}
        returnKeyType="done"
        submitBehavior="blurAndSubmit"
      />
      <Text style={styles.hint}>Hasta 100 caracteres.</Text>
      {Boolean(form.nameError) && (
        <Text accessibilityRole="alert" style={styles.error}>
          {form.nameError}
        </Text>
      )}
    </>
  );
}

function ServerIcon({
  name,
  uri,
  containerStyle,
  textStyle,
}: {
  name: string;
  uri?: string | null;
  containerStyle: StyleProp<ViewStyle>;
  textStyle: StyleProp<TextStyle>;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <View style={[containerStyle, styles.iconFrame]} accessible={false}>
      {uri && !failed ? (
        <Image
          source={{ uri }}
          style={styles.iconImage}
          resizeMode="cover"
          accessible={false}
          onError={() => setFailed(true)}
        />
      ) : (
        <Text style={textStyle}>{serverInitials(name) || 'DS'}</Text>
      )}
    </View>
  );
}
