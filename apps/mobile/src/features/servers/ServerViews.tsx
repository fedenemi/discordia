import { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  useCreateCategory,
  useCreateServer,
  useMoveChannel,
  useServerList,
  useServerDetail,
  useServerUnreadSnapshots,
  serverInitials,
  type ChannelMessagesAdapter,
  type ServerChannel,
  type ServerDetail,
  type ServerUnreadSnapshot,
  type UnreadAdapter,
} from '@discordia/shared';
import { KeyboardAwareScrollView } from '../../components/ui/KeyboardAwareScrollView';
import { mobileServersAdapter } from '../../core/mobileServersAdapter';
import { ChannelConversation } from '../messages/ChannelConversation';
import { CreateChannelForm } from './CreateChannelForm';
import { DeleteChannelConfirmation } from './DeleteChannelConfirmation';
import { InvitationsPanel } from './InvitationsPanel';
import { ReadFeedback, ServerButton } from './ServerControls';
import { styles } from './styles';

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
  useRefreshAfterFirstFocus(unread.retry);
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
  const form = useCreateServer(created, mobileServersAdapter);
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
        <View style={styles.preview} accessible={false}>
          <Text style={styles.initials}>{serverInitials(form.name) || 'DS'}</Text>
        </View>
        <Text style={styles.hint}>
          Ícono de ejemplo. Por ahora se usan las iniciales del nombre.
        </Text>
        <ServerNameField form={form} />
        {Boolean(form.error) && (
          <Text accessibilityRole="alert" style={styles.error}>
            {form.error}
          </Text>
        )}
        <ServerButton
          title={form.busy ? 'Creando…' : 'Crear servidor'}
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
  unreadAdapter,
}: {
  id: string;
  back: () => void;
  openChannel: (channelId: string) => void;
  unreadAdapter?: UnreadAdapter;
}) {
  const state = useServerDetail(id, mobileServersAdapter);
  const unread = useServerUnreadSnapshots([id], unreadAdapter);
  const [creatingChannel, setCreatingChannel] = useState(false);
  const [creatingCategory, setCreatingCategory] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [deletingChannel, setDeletingChannel] = useState<ServerChannel | null>(null);
  const [movingChannel, setMovingChannel] = useState<ServerChannel | null>(null);
  const [deletedIds, setDeletedIds] = useState<readonly string[]>([]);
  useRefreshAfterFirstFocus(state.retry);
  useRefreshAfterFirstFocus(unread.retry);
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
          <Text style={styles.eyebrow}>TU SERVIDOR</Text>
          <Text accessibilityRole="header" style={styles.title}>
            {state.data.name}
          </Text>
          <Text style={styles.text}>Estos son los canales de tu comunidad.</Text>
          {unread.snapshots[id]?.hasUnread ? (
            <UnreadBadge
              label="Actividad sin leer"
              accessibilityLabel={`Actividad sin leer en ${state.data.name}`}
            />
          ) : null}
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
                      !deletedIds.includes(channel.id),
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
                      move={() => {
                        setConfirmation('');
                        setMovingChannel(channel);
                      }}
                      remove={() => {
                        setConfirmation('');
                        setDeletingChannel(channel);
                      }}
                    />
                  ))}
              </View>
            ),
          )}
          <Text style={styles.hint}>Las llamadas estarán disponibles próximamente.</Text>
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
  move,
  remove,
}: {
  channel: ServerChannel;
  unread: boolean;
  canManageChannels: boolean;
  openChannel: (channelId: string) => void;
  move: () => void;
  remove: () => void;
}) {
  const kind = channel.kind;
  const kindLabel = kind === 'text' ? 'texto' : 'voz';
  return (
    <View style={styles.channelRow}>
      <Pressable
        accessibilityRole={kind === 'text' ? 'button' : undefined}
        accessibilityLabel={
          kind === 'text'
            ? `Abrir canal ${channel.name}${unread ? ', actividad sin leer' : ''}`
            : undefined
        }
        disabled={kind !== 'text'}
        onPress={() => openChannel(channel.id)}
        style={({ pressed }) => [styles.channelButton, pressed && styles.pressed]}>
        <Text style={[styles.channelText, styles.channelName]}>
          {kind === 'text' ? '#' : '◖◗'} {channel.name}
        </Text>
        {kind === 'text' && unread ? (
          <UnreadBadge label="Sin leer" accessible={false} />
        ) : null}
        {kind === 'text' && (
          <Text style={styles.channelArrow} accessibilityElementsHidden>
            →
          </Text>
        )}
      </Pressable>
      {canManageChannels && (
        <>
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

  if (state.data && channel?.kind === 'text') {
    return (
      <ChannelConversation
        serverName={state.data.name}
        serverId={serverId}
        channelName={channel.name}
        channelTopic={channel.topic}
        channelId={channelId}
        adapter={messagesAdapter}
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
      {channel?.kind === 'voice' && (
        <View style={styles.errorBox}>
          <Text accessibilityRole="alert" style={styles.error}>
            Las llamadas de voz estarán disponibles próximamente.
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
  server: { id: string; name: string };
  open: (id: string) => void;
  unread?: ServerUnreadSnapshot;
}) {
  return (
    <View style={styles.card}>
      <View style={styles.cover} accessible={false}>
        <Text style={styles.initials}>{serverInitials(server.name)}</Text>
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

function UnreadFeedback({
  loading,
  error,
  retry,
  active,
}: {
  loading: boolean;
  error: string;
  retry: () => void;
  active: boolean;
}) {
  if (!active) return null;
  return (
    <View style={[styles.unreadFeedback, Boolean(error) && styles.errorBox]}>
      {loading && (
        <View accessibilityLiveRegion="polite" style={styles.unreadFeedback}>
          <ActivityIndicator color="#ABA8FF" />
          <Text style={styles.text}>Actualizando actividad sin leer…</Text>
        </View>
      )}
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      <ServerButton
        title={
          error
            ? 'Reintentar indicadores'
            : loading
              ? 'Actualizando indicadores…'
              : 'Actualizar indicadores'
        }
        accessibilityLabel={
          error ? 'Reintentar actividad sin leer' : 'Actualizar actividad sin leer'
        }
        disabled={loading}
        onPress={retry}
      />
    </View>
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
        editable={!form.busy}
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
