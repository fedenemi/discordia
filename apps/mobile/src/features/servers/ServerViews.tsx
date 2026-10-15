import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { randomUUID } from 'expo-crypto';
import {
  ActivityIndicator,
  AccessibilityInfo,
  FlatList,
  Image,
  Pressable,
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
  useMoveChannel,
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
  type OwnershipTransfersAdapter,
} from '@discordia/shared';
import { KeyboardAwareScrollView } from '../../components/ui/KeyboardAwareScrollView';
import { mobileServersAdapter } from '../../core/mobileServersAdapter';
import { VoicePresenceList } from './VoicePresenceList';
import { useVoicePresenceVisibility } from './useVoicePresenceVisibility';
import {
  pickMobileServerIcon,
  ServerIconPickerError,
} from '../../core/mobileServerIconPicker';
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
import { OwnershipTransferPanel } from './OwnershipTransferPanel';

export function ServerList({
  create,
  open,
  unreadAdapter,
}: {
  create: () => void;
  open: (id: string) => void;
  unreadAdapter?: UnreadAdapter;
}) {
  const state = useServerList(mobileServersAdapter);
  const unread = useServerUnreadSnapshots(
    state.data.map(server => server.id),
    unreadAdapter,
  );
  useRefreshAfterFirstFocus(state.retry);
  return (
    <FlatList
      contentContainerStyle={styles.content}
      data={state.data ?? []}
      keyExtractor={item => item.id}
      ListHeaderComponent={
        <View style={{ gap: 16 }}>
          <Text style={styles.eyebrow}>TU COMUNIDAD</Text>
          <Text accessibilityRole="header" style={styles.title}>
            Mis servidores
          </Text>
          <Text style={styles.text}>Un lugar para encontrarte con tu gente.</Text>
          <ServerButton title="Crear servidor" primary onPress={create} />
          <ReadFeedback {...state} />
          <UnreadFeedback
            {...unread}
            active={Boolean(unreadAdapter && state.data.length)}
          />
          {Boolean(unreadAdapter?.markAll) && Boolean(state.data.length) && (
            <MarkAllRead {...unread} />
          )}
        </View>
      }
      ListEmptyComponent={
        !state.loading && !state.error ? (
          <View style={styles.empty}>
            <Text accessibilityRole="header" style={styles.subtitle}>
              Tu comunidad empieza acá
            </Text>
            <Text style={styles.text}>
              Todavía no tenés servidores. Creá el primero y dale un lugar a tus
              conversaciones.
            </Text>
          </View>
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
  created: (server: ServerDetail) => void;
}) {
  const form = useCreateServer(created, mobileServersAdapter, randomUUID);
  const [pickerError, setPickerError] = useState('');

  async function chooseIcon() {
    setPickerError('');
    try {
      const selected = await pickMobileServerIcon();
      if (selected) form.setIcon(selected);
    } catch (failure) {
      if (failure instanceof ServerIconPickerError && failure.code === 'invalid_image') {
        form.rejectIconSelection(failure.message);
        return;
      }
      setPickerError(
        failure instanceof ServerIconPickerError
          ? failure.message
          : 'No pudimos preparar la imagen seleccionada.',
      );
    }
  }

  return (
    <KeyboardAwareScrollView contentContainerStyle={styles.content}>
      <ServerButton
        title="Volver a mis servidores"
        onPress={cancel}
        disabled={form.busy}
      />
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
          disabled={form.busy || form.uncertain}
          onPress={() => chooseIcon()}
        />
        {(form.icon || form.iconError) && (
          <ServerButton
            title={form.icon ? 'Quitar imagen' : 'Descartar selección'}
            disabled={form.busy || form.uncertain}
            onPress={() => {
              form.setIcon(undefined);
              setPickerError('');
            }}
          />
        )}
        {Boolean(pickerError || form.iconError) && (
          <Text accessibilityRole="alert" style={styles.error}>
            {pickerError || form.iconError}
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
          disabled={form.busy}
          onPress={() => void form.submit()}
        />
        <ServerButton title="Cancelar" disabled={form.busy} onPress={cancel} />
      </View>
    </KeyboardAwareScrollView>
  );
}

export function ServerDetails({
  id,
  back,
  openChannel,
  rolesAdapter = mobileRolesAdapter,
  memberRolesAdapter = mobileRolesAdapter,
  profileNamesReader,
  ownershipTransfersAdapter,
  unreadAdapter,
  voicePresenceAdapter,
  refreshSession,
}: {
  id: string;
  back: () => void;
  openChannel: (channelId: string) => void;
  rolesAdapter?: RolesAdapter & RoleMembersAdapter;
  memberRolesAdapter?: RolesAdapter & MemberRolesAdapter;
  profileNamesReader?: ProfileNamesReader;
  ownershipTransfersAdapter?: OwnershipTransfersAdapter;
  unreadAdapter?: UnreadAdapter;
  voicePresenceAdapter?: VoicePresenceAdapter;
  refreshSession?: RefreshSessionHandler;
}) {
  const state = useServerDetail(id, mobileServersAdapter);
  const unread = useServerUnreadSnapshots([id], unreadAdapter);
  const [creatingChannel, setCreatingChannel] = useState(false);
  const [creatingCategory, setCreatingCategory] = useState(false);
  const [showDefaultRole, setShowDefaultRole] = useState(false);
  const [showMemberRoles, setShowMemberRoles] = useState(false);
  const [showOwnershipTransfer, setShowOwnershipTransfer] = useState(false);
  const memberRolesEntry = useRef<View>(null);
  const ownershipTransferEntry = useRef<View>(null);
  const restoreMemberRolesFocus = useRef(false);
  const [confirmation, setConfirmation] = useState('');
  const [deletingChannel, setDeletingChannel] = useState<ServerChannel | null>(null);
  const [editingChannel, setEditingChannel] = useState<ServerChannel | null>(null);
  const [movingChannel, setMovingChannel] = useState<ServerChannel | null>(null);
  const [deletedIds, setDeletedIds] = useState<readonly string[]>([]);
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
  function closeOwnershipTransfer() {
    setShowOwnershipTransfer(false);
    const handle = findNodeHandle(ownershipTransferEntry.current);
    if (handle !== null) AccessibilityInfo.setAccessibilityFocus(handle);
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
      <ServerButton title="Volver a mis servidores" onPress={back} />
      <ReadFeedback {...state} />
      <UnreadFeedback {...unread} active={Boolean(unreadAdapter && state.data)} />
      {Boolean(unreadAdapter?.markAll) && Boolean(state.data) && (
        <MarkAllRead {...unread} />
      )}
      {state.data && (
        <>
          <ServerIcon
            key={state.data.iconUrl ?? state.data.name}
            name={state.data.name}
            uri={state.data.iconUrl}
            containerStyle={styles.detailIcon}
            textStyle={styles.detailIconText}
          />
          <Text style={styles.eyebrow}>TU SERVIDOR</Text>
          <Text accessibilityRole="header" style={styles.title}>
            {state.data.name}
          </Text>
          <Text style={styles.text}>Estos son los canales de tu comunidad.</Text>
          <View accessibilityRole="summary" style={styles.invitationSection}>
            <Text style={styles.fieldLabel}>Propietario actual</Text>
            <Text selectable style={styles.text}>
              {state.data.ownerMembershipId}
            </Text>
          </View>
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
          {unread.snapshots[id]?.hasUnread ? (
            <UnreadBadge
              label="Actividad sin leer"
              accessibilityLabel={`Actividad sin leer en ${state.data.name}`}
            />
          ) : null}
          <RolesPanel serverId={state.data.id} adapter={rolesAdapter} />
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
              profileNamesReader={profileNamesReader ?? getMobileProfileNamesReader()}
              onClose={closeMemberRoles}
            />
          )}
          {ownershipTransfersAdapter && (
            <Pressable
              ref={ownershipTransferEntry}
              accessibilityRole="button"
              accessibilityLabel="Transferir propiedad"
              onPress={() => setShowOwnershipTransfer(true)}
              style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
              <Text style={styles.buttonText}>Transferir propiedad</Text>
            </Pressable>
          )}
          {showOwnershipTransfer && ownershipTransfersAdapter && (
            <OwnershipTransferPanel
              serverId={state.data.id}
              ownerMembershipId={state.data.ownerMembershipId}
              adapter={ownershipTransfersAdapter}
              membersAdapter={memberRolesAdapter}
              profileNamesReader={profileNamesReader ?? getMobileProfileNamesReader()}
              refreshServer={async () => state.retry()}
              onClose={closeOwnershipTransfer}
            />
          )}
          <ModerationPanel
            serverId={state.data.id}
            enabled={state.data.canBanMembers === true && !state.error}
            refreshNavigation={state.retry}
          />
          <InvitationsPanel serverId={state.data.id} />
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
              serverId={state.data.id}
              channel={movingChannel}
              categories={state.data.categories ?? []}
              cancel={() => setMovingChannel(null)}
              moved={channel => {
                setMovingChannel(null);
                setConfirmation(`Canal ${channel.name} movido.`);
                state.retry();
              }}
            />
          )}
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
          {[{ id: null, name: 'General' }, ...(state.data.categories ?? [])].map(
            category => (
              <View key={category.id ?? 'general'} style={styles.channelGroup}>
                <Text accessibilityRole="header" style={styles.eyebrow}>
                  {category.name}
                </Text>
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
                      key={channel.id}
                      channel={channel}
                      unread={Boolean(
                        channel.kind === 'text' &&
                        unread.snapshots[id]?.unreadChannelIds.includes(channel.id),
                      )}
                      canManageChannels={Boolean(state.data?.canDeleteChannels)}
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
            ),
          )}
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
    <View style={styles.channelForm}>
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
    </View>
  );
}

function MoveDestinationControls({
  categories,
  placement,
  cancel,
}: {
  categories: ServerDetail['categories'];
  placement: ReturnType<typeof useMoveChannel>;
  cancel: () => void;
}) {
  return (
    <View style={styles.formActions}>
      <ServerButton
        title="Mover a General"
        disabled={placement.busy}
        onPress={() => void placement.move(null)}
      />
      {categories.map(category => (
        <ServerButton
          key={category.id}
          title={`Mover a ${category.name}`}
          primary
          disabled={placement.busy}
          onPress={() => void placement.move(category.id)}
        />
      ))}
      <ServerButton title="Cancelar" disabled={placement.busy} onPress={cancel} />
    </View>
  );
}

function MoveChannelPanel({
  serverId,
  channel,
  categories,
  cancel,
  moved,
}: {
  serverId: string;
  channel: ServerChannel;
  categories: ServerDetail['categories'];
  cancel: () => void;
  moved: (channel: ServerChannel) => void;
}) {
  const placement = useMoveChannel(serverId, channel, moved, mobileServersAdapter);
  return (
    <View style={styles.channelForm}>
      <Text style={styles.eyebrow}>ORGANIZAR CANAL</Text>
      <Text accessibilityRole="header" style={styles.subtitle}>
        Mover {channel.name}
      </Text>
      <Text style={styles.text}>
        Elegí General para dejar el canal fuera de una categoría.
      </Text>
      {Boolean(placement.error) && (
        <Text accessibilityRole="alert" style={styles.error}>
          {placement.error}
        </Text>
      )}
      <MoveDestinationControls
        categories={categories}
        placement={placement}
        cancel={cancel}
      />
    </View>
  );
}

function MobileChannelEntry({
  channel,
  unread,
  canManageChannels,
  openChannel,
  edit,
  move,
  remove,
  presence,
  voicePresenceAdapter,
}: {
  channel: ServerChannel;
  unread: boolean;
  canManageChannels: boolean;
  openChannel: (channelId: string) => void;
  edit: () => void;
  move: () => void;
  remove: () => void;
  presence: ReturnType<typeof useVoicePresence>;
  voicePresenceAdapter?: VoicePresenceAdapter;
}) {
  const kind = channel.kind;
  const kindLabel = kind === 'text' ? 'texto' : 'voz';
  return (
    <View>
      <View style={styles.channelRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Abrir canal ${channel.name}${
            kind === 'text' && unread ? ', actividad sin leer' : ''
          }`}
          onPress={() => openChannel(channel.id)}
          style={({ pressed }) => [styles.channelButton, pressed && styles.pressed]}>
          <Text style={[styles.channelText, styles.channelName]}>
            {kind === 'text' ? '#' : '◖◗'} {channel.name}
          </Text>
          {kind === 'text' && unread ? (
            <UnreadBadge label="Sin leer" accessible={false} />
          ) : null}
          <Text style={styles.channelArrow} accessibilityElementsHidden>
            →
          </Text>
        </Pressable>
        {canManageChannels && (
          <>
            <ServerButton
              title="Editar"
              accessibilityLabel={`Editar canal de ${kindLabel} ${channel.name}`}
              onPress={edit}
            />
            <ServerButton
              title="Mover"
              accessibilityLabel={`Mover canal de ${kindLabel} ${channel.name}`}
              onPress={move}
            />
            <ServerButton
              title="Eliminar"
              accessibilityLabel={`Eliminar canal de ${kindLabel} ${channel.name}`}
              destructive
              onPress={remove}
            />
          </>
        )}
      </View>
      {kind === 'voice' && voicePresenceAdapter && (
        <VoicePresenceList state={presence.channels[channel.id]} retry={presence.retry} />
      )}
    </View>
  );
}

export function ChannelRoute({
  serverId,
  channelId,
  messagesAdapter,
  unreadAdapter,
  back,
}: {
  serverId: string;
  channelId: string;
  messagesAdapter: ChannelMessagesAdapter;
  unreadAdapter?: UnreadAdapter;
  back: () => void;
}) {
  const state = useServerDetail(serverId, mobileServersAdapter);
  const channel = state.data?.channels.find(({ id }) => id === channelId);

  if (channel?.kind === 'voice') {
    return (
      <VoiceChannel
        key={`${serverId}/${channelId}`}
        serverId={serverId}
        channelId={channelId}
        channelName={channel.name}
        back={back}
      />
    );
  }

  if (state.data && channel?.kind === 'text') {
    return (
      <ChannelConversation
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
    <View style={styles.card}>
      <ServerIcon
        key={server.iconUrl ?? server.name}
        name={server.name}
        uri={server.iconUrl}
        containerStyle={styles.cover}
        textStyle={styles.initials}
      />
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
        <Text style={styles.hint}>Tu espacio de texto y voz</Text>
        <ServerButton
          title={`Abrir ${server.name}`}
          accessibilityLabel={`Abrir ${server.name}${
            unread?.hasUnread ? ', actividad sin leer' : ''
          }`}
          onPress={() => open(server.id)}
        />
      </View>
    </View>
  );
}

function UnreadBadge({
  label,
  accessibilityLabel,
  accessible = true,
}: {
  label: string;
  accessibilityLabel?: string;
  accessible?: boolean;
}) {
  return (
    <View
      accessible={accessible}
      accessibilityLabel={accessibilityLabel}
      style={styles.unreadBadge}>
      <Text accessible={false} style={styles.unreadBadgeText}>
        {label}
      </Text>
    </View>
  );
}

type UnreadFeedbackProps = Readonly<{
  loading: boolean;
  error: string;
  retry: () => void;
  active: boolean;
  health: ReturnType<typeof useServerUnreadSnapshots>['health'];
}>;

function UnreadFeedback({ loading, error, retry, active, health }: UnreadFeedbackProps) {
  if (!active) return null;
  return (
    <View style={[styles.unreadFeedback, Boolean(error) && styles.errorBox]}>
      <UnreadFeedbackStatus loading={loading} error={error} health={health} />
      <ServerButton
        title={unreadRefreshTitle(error, loading)}
        accessibilityLabel={
          error ? 'Reintentar actividad sin leer' : 'Actualizar actividad sin leer'
        }
        disabled={loading}
        onPress={retry}
      />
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
      {loading && (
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

function unreadRefreshTitle(error: string, loading: boolean) {
  if (error) return 'Reintentar indicadores';
  if (loading) return 'Actualizando indicadores…';
  return 'Actualizar indicadores';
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

/**
 * The shared server hooks fetch on mount. Ignore the route's first focus event
 * so it does not duplicate that read, then refresh after server navigation
 * returns to the foreground.
 */
function useRefreshAfterFirstFocus(refresh: () => void) {
  const focusedOnce = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (focusedOnce.current) refresh();
      else focusedOnce.current = true;
    }, [refresh]),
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
