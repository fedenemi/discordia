import { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  useCreateServer,
  useServerList,
  useServerDetail,
  useServerUnreadSnapshots,
  serverInitials,
  type ServerDetail,
  type ServerUnreadSnapshot,
  type UnreadAdapter,
} from '@discordia/shared';
import { mobileServersAdapter } from '../../core/mobileServersAdapter';
import { mobileUnreadAdapter } from '../../core/mobileUnreadAdapter';
import { CreateChannelForm } from './CreateChannelForm';
import { InvitationsPanel } from './InvitationsPanel';
import { ReadFeedback, ServerButton } from './ServerControls';
import { styles } from './styles';

export function ServerList({
  create,
  open,
  unreadAdapter = mobileUnreadAdapter,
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
          <UnreadFeedback {...unread} />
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
    <KeyboardAvoidingView
      style={styles.body}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}>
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
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

export function ServerDetails({
  id,
  back,
  unreadAdapter = mobileUnreadAdapter,
}: {
  id: string;
  back: () => void;
  unreadAdapter?: UnreadAdapter;
}) {
  const state = useServerDetail(id, mobileServersAdapter);
  const unread = useServerUnreadSnapshots([id], unreadAdapter);
  const [creatingChannel, setCreatingChannel] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  useRefreshAfterFirstFocus(state.retry);
  useRefreshAfterFirstFocus(unread.retry);
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <ServerButton title="Volver a mis servidores" onPress={back} />
      <ReadFeedback {...state} />
      <UnreadFeedback {...unread} />
      {state.data && (
        <>
          <Text style={styles.eyebrow}>TU SERVIDOR</Text>
          <Text accessibilityRole="header" style={styles.title}>
            {state.data.name}
          </Text>
          <Text style={styles.text}>Estos son los canales de tu comunidad.</Text>
          {unread.snapshots[id]?.hasUnread ? (
            <UnreadBadge label="Actividad sin leer" />
          ) : null}
          <InvitationsPanel serverId={state.data.id} />
          <ServerButton
            title="Crear canal"
            primary
            onPress={() => {
              setConfirmation('');
              setCreatingChannel(true);
            }}
          />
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
          {(['text', 'voice'] as const).map(kind => (
            <View key={kind} style={styles.channelGroup}>
              <Text accessibilityRole="header" style={styles.eyebrow}>
                {kind === 'text' ? 'CANALES DE TEXTO' : 'CANALES DE VOZ'}
              </Text>
              {state.data?.channels
                .filter(channel => channel.kind === kind)
                .map(channel => (
                  <View key={channel.id} style={styles.channel}>
                    <Text style={styles.channelText}>
                      {kind === 'text' ? '#' : '◖◗'} {channel.name}
                    </Text>
                    {kind === 'text' &&
                    unread.snapshots[id]?.unreadChannelIds.includes(channel.id) ? (
                      <UnreadBadge label="Sin leer" />
                    ) : null}
                  </View>
                ))}
            </View>
          ))}
          <Text style={styles.hint}>
            El chat y las llamadas estarán disponibles próximamente.
          </Text>
        </>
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
        {unread?.hasUnread ? <UnreadBadge label="Actividad sin leer" /> : null}
        <Text style={styles.hint}>Tu espacio de texto y voz</Text>
        <ServerButton title={`Abrir ${server.name}`} onPress={() => open(server.id)} />
      </View>
    </View>
  );
}

function UnreadBadge({ label }: { label: string }) {
  return (
    <View accessibilityLabel={label} style={styles.unreadBadge}>
      <Text style={styles.unreadBadgeText}>{label}</Text>
    </View>
  );
}

function UnreadFeedback({
  loading,
  error,
  retry,
}: {
  loading: boolean;
  error: string;
  retry: () => void;
}) {
  if (loading) {
    return (
      <View accessibilityLiveRegion="polite" style={styles.unreadFeedback}>
        <ActivityIndicator color="#ABA8FF" />
        <Text style={styles.text}>Actualizando actividad sin leer…</Text>
      </View>
    );
  }
  if (!error) return null;
  return (
    <View style={[styles.errorBox, styles.unreadFeedback]}>
      <Text accessibilityRole="alert" style={styles.error}>
        {error}
      </Text>
      <ServerButton title="Reintentar indicadores" onPress={retry} />
    </View>
  );
}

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
