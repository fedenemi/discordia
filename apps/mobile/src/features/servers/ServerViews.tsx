import { MotionView } from '../../components/ui/MotionView';
import { DashboardReveal } from './DashboardReveal';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { ServerManagement, type ManagementSection } from './ServerManagement';
import { useEffect, useRef, useState } from 'react';
import { useRefreshAfterFirstFocus } from './useRefreshAfterFirstFocus';
import { randomUUID } from 'expo-crypto';
import {
  ActivityIndicator,
  AccessibilityInfo,
  FlatList,
  Image,
  ScrollView,
  Text,
  TextInput,
  View,
  findNodeHandle,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import {
  useCreateCategory,
  useCreateServer,
  useReorderNavigation,
  useServerList,
  useServerDetail,
  useServerUnreadSnapshots,
  useVoicePresence,
  type VoicePresenceAdapter,
  type RefreshSessionHandler,
  type RolesAdapter,
  type RoleMembersAdapter,
  type MemberRolesAdapter,
  type ProfileNamesReader,
  serverInitials,
  type ChannelMessagesAdapter,
  type ServerChannel,
  type ServerDetail,
  type ServerSummary,
  type ServerUnreadSnapshot,
  type UnreadAdapter,
} from '@discordia/shared';
import { KeyboardAwareScrollView } from '../../components/ui/KeyboardAwareScrollView';
import { mobileServersAdapter } from '../../core/mobileServersAdapter';
import { MobileChannelEntry, UnreadBadge } from './MobileChannelEntry';
import { useVoicePresenceVisibility } from './useVoicePresenceVisibility';
import { useMobileServerIconPicker } from '../../core/mobileServerIconPicker';
import { ChannelConversation } from '../messages/ChannelConversation';
import { VoiceChannel } from '../voice/VoiceChannel';
import { CreateChannelForm } from './CreateChannelForm';
import { DeleteChannelConfirmation } from './DeleteChannelConfirmation';
import { EditChannelForm } from './EditChannelForm';
import { InvitationsPanel } from './InvitationsPanel';
import { DefaultRolePanel } from './DefaultRolePanel';
import { RolesPanel } from './RolesPanel';
import { MemberRolesPanel } from './MemberRolesPanel';
import { ModerationPanel } from './ModerationPanel';
import { ReadFeedback, ServerButton } from './ServerControls';
import { styles } from './styles';
import { mobileRolesAdapter } from '../../core/mobileRolesAdapter';
import { getMobileProfileNamesReader } from '../../core/mobileProfileNamesReader';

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
  const form = useCreateServer(created, mobileServersAdapter, randomUUID);
  const picker = useMobileServerIconPicker(form);

  return (
    <KeyboardAwareScrollView contentContainerStyle={styles.content}>
      <ServerButton title="Volver" onPress={cancel} disabled={form.busy} />
      <Text style={styles.eyebrow}>UN NUEVO ESPACIO</Text>
      <Text accessibilityRole="header" style={styles.title}>
        Crear servidor
      </Text>
      <Text style={styles.text}>Empezá con un canal de texto y uno de voz.</Text>
      <View style={styles.form}>
        <ServerIcon
          key={form.icon?.kind === 'native' ? form.icon.uri : 'server-preview'}
          name={form.name}
          uri={form.icon?.kind === 'native' ? form.icon.uri : undefined}
          containerStyle={styles.preview}
          textStyle={styles.initials}
        />
        <Text style={styles.hint}>Opcional. JPEG, PNG o WebP; hasta 5 MiB.</Text>
        <ServerButton
          title="Elegir imagen"
          disabled={form.busy || form.uncertain || picker.choosing}
          onPress={() => void picker.choose()}
        />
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
        <ServerButton title="Cancelar" disabled={form.busy} onPress={cancel} />
      </View>
    </KeyboardAwareScrollView>
  );
}

export function ServerDetails({
  navigationExpanded = false,
  id,
  back,
  openChannel,
  rolesAdapter = mobileRolesAdapter,
  memberRolesAdapter = mobileRolesAdapter,
  profileNamesReader,
  unreadAdapter,
  voicePresenceAdapter,
  refreshSession,
}: {
  id: string;
  navigationExpanded?: boolean;
  back: () => void;
  openChannel: (channelId: string) => void;
  rolesAdapter?: RolesAdapter & RoleMembersAdapter;
  memberRolesAdapter?: RolesAdapter & MemberRolesAdapter;
  profileNamesReader?: ProfileNamesReader;
  unreadAdapter?: UnreadAdapter;
  voicePresenceAdapter?: VoicePresenceAdapter;
  refreshSession?: RefreshSessionHandler;
}) {
  const navigationVisible = useVoicePresenceVisibility(
    Boolean(mobileServersAdapter.navigationLive),
  );
  const state = useServerDetail(id, mobileServersAdapter, { active: navigationVisible });
  const unread = useServerUnreadSnapshots([id], unreadAdapter);
  const [managementSection, setManagementSection] = useState<ManagementSection>();
  const [creatingChannel, setCreatingChannel] = useState(false);
  const [creatingCategory, setCreatingCategory] = useState(false);
  const [showDefaultRole, setShowDefaultRole] = useState(false);
  const [showMemberRoles, setShowMemberRoles] = useState(false);
  const memberRolesEntry = useRef<View>(null);
  const restoreMemberRolesFocus = useRef(false);
  const [confirmation, setConfirmation] = useState('');
  const [deletingChannel, setDeletingChannel] = useState<ServerChannel | null>(null);
  const [editingChannel, setEditingChannel] = useState<ServerChannel | null>(null);
  const [movingChannel, setMovingChannel] = useState<ServerChannel | null>(null);
  const [deletedIds, setDeletedIds] = useState<readonly string[]>([]);
  const [observedNavigation, setObservedNavigation] = useState<ServerDetail>();
  const ordering = useReorderNavigation(
    state.data,
    () => {
      setMovingChannel(null);
      setConfirmation('Orden de navegación actualizado.');
      state.retry();
    },
    mobileServersAdapter,
  );
  if (state.data && !state.loading && !state.error && observedNavigation !== state.data) {
    setObservedNavigation(state.data);
    const includes = (channel: ServerChannel | null) =>
      !channel || state.data?.channels.some(item => item.id === channel.id);
    if (!includes(editingChannel)) setEditingChannel(null);
    if (!includes(deletingChannel)) setDeletingChannel(null);
    if (!includes(movingChannel)) setMovingChannel(null);
  }
  useEffect(() => {
    if (!showMemberRoles && restoreMemberRolesFocus.current) {
      restoreMemberRolesFocus.current = false;
      const handle = findNodeHandle(memberRolesEntry.current);
      if (handle !== null) AccessibilityInfo.setAccessibilityFocus(handle);
    }
  }, [showMemberRoles]);
  function closeMemberRoles() {
    restoreMemberRolesFocus.current = true;
    setShowMemberRoles(false);
  }
  const visible = useVoicePresenceVisibility(Boolean(voicePresenceAdapter));
  const presence = useVoicePresence(
    id,
    state.data && !state.error
      ? state.data.channels
          .filter(channel => channel.kind === 'voice' && !deletedIds.includes(channel.id))
          .map(channel => channel.id)
      : [],
    voicePresenceAdapter,
    refreshSession,
    visible,
  );
  useRefreshAfterFirstFocus(state.retry);
  return (
    <KeyboardAwareScrollView contentContainerStyle={styles.content}>
      <ServerButton title="Cambiar servidor" onPress={back} />
      <ReadFeedback {...state} />
      <UnreadFeedback {...unread} active={Boolean(unreadAdapter && state.data)} />
      {Boolean(unreadAdapter?.markAll) && Boolean(state.data) && (
        <MarkAllRead {...unread} />
      )}
      {state.data && (
        <>
          <View style={styles.detailHeader}>
            <ServerIcon
              key={state.data.iconUrl ?? state.data.name}
              name={state.data.name}
              uri={state.data.iconUrl}
              containerStyle={styles.detailIcon}
              textStyle={styles.detailIconText}
            />
            <View style={styles.detailIdentity}>
              <Text accessibilityRole="header" style={styles.title}>
                {state.data.name}
              </Text>
              {unread.snapshots[id]?.hasUnread ? (
                <UnreadBadge
                  label="Actividad sin leer"
                  accessibilityLabel={`Actividad sin leer en ${state.data.name}`}
                />
              ) : null}
            </View>
            <ServerButton
              title="Administrar servidor"
              expanded={Boolean(managementSection)}
              onPress={() =>
                setManagementSection(managementSection ? undefined : 'channels')
              }
            />
          </View>
          <ServerManagement
            backEnabled={!navigationExpanded}
            active={managementSection}
            select={setManagementSection}
            channels={
              <>
                {ordering.busy && (
                  <Text accessibilityLiveRegion="polite" style={styles.hint}>
                    Guardando el nuevo orden…
                  </Text>
                )}
                {Boolean(ordering.error) && (
                  <Text accessibilityRole="alert" style={styles.error}>
                    {ordering.error}
                  </Text>
                )}
                <ServerButton
                  title="Crear canal"
                  primary
                  onPress={() => {
                    setConfirmation('');
                    setCreatingCategory(false);
                    setCreatingChannel(true);
                  }}
                />
                {state.data.canDeleteChannels && (
                  <ServerButton
                    title="Crear categoría"
                    primary
                    accessibilityLabel="Crear categoría"
                    onPress={() => {
                      setConfirmation('');
                      setCreatingChannel(false);
                      setCreatingCategory(true);
                    }}
                  />
                )}
                {Boolean(confirmation) && (
                  <Text accessibilityRole="alert" style={styles.success}>
                    {confirmation}
                  </Text>
                )}
                {creatingChannel && (
                  <CreateChannelForm
                    serverId={state.data.id}
                    adapter={mobileServersAdapter}
                    cancel={() => setCreatingChannel(false)}
                    created={channel => {
                      setCreatingChannel(false);
                      setConfirmation(`Canal ${channel.name} creado.`);
                      state.retry();
                    }}
                  />
                )}
                {creatingCategory && (
                  <CreateCategoryForm
                    serverId={state.data.id}
                    cancel={() => setCreatingCategory(false)}
                    created={category => {
                      setCreatingCategory(false);
                      setConfirmation(`Categoría ${category.name} creada.`);
                      state.retry();
                    }}
                  />
                )}
                {deletingChannel && (
                  <DeleteChannelConfirmation
                    key={deletingChannel.id}
                    serverId={state.data.id}
                    channel={deletingChannel}
                    adapter={mobileServersAdapter}
                    cancel={() => setDeletingChannel(null)}
                    refresh={() => {
                      setDeletingChannel(null);
                      state.retry();
                    }}
                    deleted={() => {
                      setDeletedIds(ids => [...ids, deletingChannel.id]);
                      setDeletingChannel(null);
                      setConfirmation(
                        `Canal ${deletingChannel.name} retirado. Su historial se está borrando.`,
                      );
                      state.retry();
                    }}
                  />
                )}
                {editingChannel && (
                  <EditChannelForm
                    key={editingChannel.id}
                    serverId={state.data.id}
                    channel={editingChannel}
                    adapter={mobileServersAdapter}
                    cancel={() => setEditingChannel(null)}
                    updated={channel => {
                      setEditingChannel(null);
                      setConfirmation(`Canal ${channel.name} actualizado.`);
                      state.retry();
                    }}
                  />
                )}
                {movingChannel && (
                  <MoveChannelPanel
                    server={state.data}
                    channel={movingChannel}
                    ordering={ordering}
                    disabled={state.stale}
                    cancel={() => setMovingChannel(null)}
                  />
                )}
              </>
            }
            roles={
              <>
                <RolesPanel serverId={state.data.id} adapter={rolesAdapter} />
                <ServerButton
                  title="Rol predeterminado"
                  onPress={() => setShowDefaultRole(true)}
                />
                {showDefaultRole && (
                  <View style={{ gap: 12 }}>
                    <ServerButton
                      title="Cerrar rol predeterminado"
                      onPress={() => setShowDefaultRole(false)}
                    />
                    <DefaultRolePanel serverId={state.data.id} adapter={rolesAdapter} />
                  </View>
                )}
              </>
            }
            members={
              <>
                <Pressable
                  ref={memberRolesEntry}
                  accessibilityRole="button"
                  accessibilityLabel="Roles de miembros"
                  accessibilityState={{ expanded: showMemberRoles }}
                  onPress={() => setShowMemberRoles(true)}
                  style={({ pressed }) => [
                    styles.button,
                    styles.primary,
                    pressed && styles.pressed,
                  ]}>
                  <Text style={styles.buttonText}>Roles de miembros</Text>
                </Pressable>
                {showMemberRoles && (
                  <MemberRolesPanel
                    serverId={state.data.id}
                    adapter={memberRolesAdapter}
                    profileNamesReader={
                      profileNamesReader ?? getMobileProfileNamesReader()
                    }
                    onClose={closeMemberRoles}
                  />
                )}
              </>
            }
            invitations={
              <>
                <InvitationsPanel serverId={state.data.id} />
              </>
            }
            moderation={
              <>
                <ModerationPanel
                  serverId={state.data.id}
                  enabled={state.data.canBanMembers === true && !state.error}
                  refreshNavigation={state.retry}
                />
              </>
            }
          />
          <View
            style={
              managementSection && managementSection !== 'channels'
                ? { display: 'none' }
                : undefined
            }>
            {presence.pageCount > 1 && (
              <View>
                <ServerButton
                  title="Canales de voz anteriores"
                  disabled={presence.page === 0}
                  onPress={() => presence.setPage(presence.page - 1)}
                />
                <Text style={styles.hint}>
                  Grupo {presence.page + 1} de {presence.pageCount}
                </Text>
                <ServerButton
                  title="Canales de voz siguientes"
                  disabled={presence.page + 1 === presence.pageCount}
                  onPress={() => presence.setPage(presence.page + 1)}
                />
              </View>
            )}
            {!state.data.channels.length && !state.data.categories.length && (
              <Text accessibilityLiveRegion="polite" style={styles.text}>
                No hay canales disponibles.
              </Text>
            )}
            {(state.data.channels.length || state.data.categories.length
              ? [{ id: null, name: 'General' }, ...(state.data.categories ?? [])]
              : []
            ).map(category => {
              const categoryPosition =
                category.id === null ? undefined : category.position;
              return (
                <View key={category.id ?? 'general'} style={styles.channelGroup}>
                  <View style={styles.categoryHeading}>
                    <Text accessibilityRole="header" style={styles.eyebrow}>
                      {category.name}
                    </Text>
                    {managementSection === 'channels' &&
                      state.data?.canDeleteChannels &&
                      category.id !== null && (
                        <View
                          accessibilityRole="toolbar"
                          accessibilityLabel={`Orden de la categoría ${category.name}`}
                          style={styles.orderActions}>
                          <ServerButton
                            title="↑"
                            accessibilityLabel={`Mover categoría ${category.name} hacia arriba`}
                            disabled={
                              state.stale ||
                              ordering.busy ||
                              categoryPosition === undefined ||
                              categoryPosition === 0
                            }
                            onPress={() => {
                              if (categoryPosition === undefined) return;
                              void ordering.reorder({
                                resourceType: 'category',
                                resourceId: category.id,
                                position: categoryPosition - 1,
                              });
                            }}
                          />
                          <ServerButton
                            title="↓"
                            accessibilityLabel={`Mover categoría ${category.name} hacia abajo`}
                            disabled={
                              state.stale ||
                              ordering.busy ||
                              categoryPosition === undefined ||
                              categoryPosition + 1 >= (state.data?.categories.length ?? 0)
                            }
                            onPress={() => {
                              if (categoryPosition === undefined) return;
                              void ordering.reorder({
                                resourceType: 'category',
                                resourceId: category.id,
                                position: categoryPosition + 1,
                              });
                            }}
                          />
                        </View>
                      )}
                  </View>
                  {state.data?.channels
                    .filter(
                      channel =>
                        (channel.categoryId ?? null) === category.id &&
                        !deletedIds.includes(channel.id) &&
                        (channel.kind !== 'voice' ||
                          presence.visibleIds.includes(channel.id)),
                    )
                    .map(channel => (
                      <MobileChannelEntry
                        disabled={state.stale}
                        key={channel.id}
                        channel={channel}
                        unread={Boolean(
                          channel.kind === 'text' &&
                          unread.snapshots[id]?.unreadChannelIds.includes(channel.id),
                        )}
                        canManageChannels={
                          managementSection === 'channels' &&
                          Boolean(state.data?.canDeleteChannels)
                        }
                        managementDisabled={state.stale || ordering.busy}
                        openChannel={openChannel}
                        edit={() => {
                          setConfirmation('');
                          setEditingChannel(channel);
                        }}
                        move={() => {
                          setConfirmation('');
                          setMovingChannel(channel);
                        }}
                        remove={() => {
                          setConfirmation('');
                          setDeletingChannel(channel);
                        }}
                        presence={presence}
                        voicePresenceAdapter={voicePresenceAdapter}
                      />
                    ))}
                </View>
              );
            })}
          </View>
        </>
      )}
    </KeyboardAwareScrollView>
  );
}

function CategoryNameField({ form }: { form: ReturnType<typeof useCreateCategory> }) {
  return (
    <>
      <Text nativeID="category-name-label" style={styles.fieldLabel}>
        Nombre de la categoría
      </Text>
      <TextInput
        accessibilityLabel="Nombre de la categoría"
        accessibilityLabelledBy="category-name-label"
        accessibilityHint="Hasta 100 caracteres"
        value={form.name}
        onChangeText={form.setName}
        editable={!form.busy}
        placeholder="Por ejemplo, Equipo"
        placeholderTextColor="#A6A6B8"
        style={[styles.input, Boolean(form.nameError) && styles.invalid]}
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

function CreateCategoryForm({
  serverId,
  cancel,
  created,
}: {
  serverId: string;
  cancel: () => void;
  created: (category: ServerDetail['categories'][number]) => void;
}) {
  const form = useCreateCategory(serverId, created, mobileServersAdapter);
  return (
    <MotionView style={styles.channelForm}>
      <Text style={styles.eyebrow}>NUEVA CATEGORÍA</Text>
      <Text accessibilityRole="header" style={styles.subtitle}>
        Crear una categoría
      </Text>
      <CategoryNameField form={form} />
      {Boolean(form.error) && (
        <Text accessibilityRole="alert" style={styles.error}>
          {form.error}
        </Text>
      )}
      <View style={styles.formActions}>
        <ServerButton title="Cancelar" disabled={form.busy} onPress={cancel} />
        <ServerButton
          title={form.busy ? 'Creando categoría…' : 'Confirmar creación de categoría'}
          primary
          disabled={form.busy}
          onPress={() => void form.submit()}
        />
      </View>
    </MotionView>
  );
}

function MoveDestinationControls({
  server,
  channel,
  ordering,
  disabled,
  cancel,
}: {
  server: ServerDetail;
  channel: ServerChannel;
  ordering: ReturnType<typeof useReorderNavigation>;
  disabled: boolean;
  cancel: () => void;
}) {
  const categoryId = channel.categoryId ?? null;
  const groupSize = server.channels.filter(
    item => (item.categoryId ?? null) === categoryId,
  ).length;
  const destinations = [{ id: null, name: 'General' }, ...server.categories];
  return (
    <View style={styles.formActions}>
      <ServerButton
        title="Subir"
        accessibilityLabel={`Mover canal ${channel.name} hacia arriba`}
        disabled={disabled || ordering.busy || channel.position === 0}
        onPress={() =>
          void ordering.reorder({
            resourceType: 'channel',
            resourceId: channel.id,
            categoryId,
            position: channel.position - 1,
          })
        }
      />
      <ServerButton
        title="Bajar"
        accessibilityLabel={`Mover canal ${channel.name} hacia abajo`}
        disabled={disabled || ordering.busy || channel.position + 1 >= groupSize}
        onPress={() =>
          void ordering.reorder({
            resourceType: 'channel',
            resourceId: channel.id,
            categoryId,
            position: channel.position + 1,
          })
        }
      />
      {destinations.map(destination => (
        <ServerButton
          key={destination.id ?? 'general'}
          title={`Mover a ${destination.name} al final`}
          primary
          disabled={disabled || ordering.busy || destination.id === categoryId}
          onPress={() =>
            void ordering.reorder({
              resourceType: 'channel',
              resourceId: channel.id,
              categoryId: destination.id,
              position: server.channels.filter(
                item => (item.categoryId ?? null) === destination.id,
              ).length,
            })
          }
        />
      ))}
      <ServerButton title="Cancelar" disabled={ordering.busy} onPress={cancel} />
    </View>
  );
}

function MoveChannelPanel({
  server,
  channel,
  ordering,
  disabled,
  cancel,
}: {
  server: ServerDetail;
  channel: ServerChannel;
  ordering: ReturnType<typeof useReorderNavigation>;
  disabled: boolean;
  cancel: () => void;
}) {
  return (
    <MotionView style={styles.channelForm}>
      <Text style={styles.eyebrow}>ORGANIZAR CANAL</Text>
      <Text accessibilityRole="header" style={styles.subtitle}>
        Mover {channel.name}
      </Text>
      <Text style={styles.text}>
        Elegí General para dejar el canal fuera de una categoría.
      </Text>
      <MoveDestinationControls
        server={server}
        channel={channel}
        ordering={ordering}
        disabled={disabled}
        cancel={cancel}
      />
    </MotionView>
  );
}

export function ChannelRoute({
  serverId,
  channelId,
  topInset,
  messagesAdapter,
  unreadAdapter,
  back,
}: {
  serverId: string;
  channelId: string;
  topInset?: number;
  messagesAdapter: ChannelMessagesAdapter;
  unreadAdapter?: UnreadAdapter;
  back: () => void;
}) {
  const active = useVoicePresenceVisibility(Boolean(mobileServersAdapter.navigationLive));
  const state = useServerDetail(serverId, mobileServersAdapter, { active });
  const channel = state.data?.channels.find(({ id }) => id === channelId);

  if (channel?.kind === 'voice') {
    return (
      <>
        <ReadFeedback {...state} />
        <VoiceChannel
          entryDisabled={state.stale}
          key={`${serverId}/${channelId}`}
          serverId={serverId}
          channelId={channelId}
          channelName={channel.name}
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
      {Boolean(markAllError) && (
        <Text accessibilityRole="alert" style={styles.error}>
          {markAllError}
        </Text>
      )}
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
