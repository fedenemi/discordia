import { useState } from 'react';
import { useFocusEffect } from 'expo-router';
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  useCreateServer,
  useServerList,
  useServerDetail,
  serverInitials,
  type ChannelMessagesAdapter,
  type ServerChannel,
  type ServerDetail,
} from '@discordia/shared';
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
}: {
  create: () => void;
  open: (id: string) => void;
}) {
  const state = useServerList(mobileServersAdapter);
  useFocusEffect(state.retry);
  return (
    <View style={styles.body}>
      <FlatList
        contentContainerStyle={styles.listContent}
        data={state.data ?? []}
        keyExtractor={item => item.id}
        ListHeaderComponent={
          <View style={{ gap: 8, marginBottom: 8 }}>
            <Text accessibilityRole="header" style={styles.title}>
              Mis servidores
            </Text>
            <ReadFeedback {...state} />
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
        renderItem={({ item }) => <ServerCard server={item} open={open} />}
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
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Crear servidor"
        onPress={create}
        style={({ pressed }) => [styles.floatingCreate, pressed && styles.pressed]}>
        <Text style={styles.floatingIcon}>+</Text>
      </Pressable>
    </View>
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
  openChannel,
}: {
  id: string;
  back: () => void;
  openChannel: (channelId: string) => void;
}) {
  const state = useServerDetail(id, mobileServersAdapter);
  const [creatingChannel, setCreatingChannel] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [deletingChannel, setDeletingChannel] = useState<ServerChannel | null>(null);
  const [deletedIds, setDeletedIds] = useState<readonly string[]>([]);
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <ServerButton title="Volver a mis servidores" onPress={back} />
      <ReadFeedback {...state} />
      {state.data && (
        <>
          <Text style={styles.eyebrow}>TU SERVIDOR</Text>
          <Text accessibilityRole="header" style={styles.title}>
            {state.data.name}
          </Text>
          <Text style={styles.text}>Estos son los canales de tu comunidad.</Text>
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
          {(['text', 'voice'] as const).map(kind => (
            <View key={kind} style={styles.channelGroup}>
              <Text accessibilityRole="header" style={styles.eyebrow}>
                {kind === 'text' ? 'CANALES DE TEXTO' : 'CANALES DE VOZ'}
              </Text>
              {state.data?.channels
                .filter(
                  channel => channel.kind === kind && !deletedIds.includes(channel.id),
                )
                .map(channel => (
                  <View key={channel.id} style={styles.channelRow}>
                    <Pressable
                      accessibilityRole={kind === 'text' ? 'button' : undefined}
                      accessibilityLabel={
                        kind === 'text' ? `Abrir canal ${channel.name}` : undefined
                      }
                      disabled={kind !== 'text'}
                      onPress={() => openChannel(channel.id)}
                      style={({ pressed }) => [
                        styles.channelButton,
                        styles.channelName,
                        pressed && styles.pressed,
                      ]}>
                      <Text style={styles.channelText}>
                        {kind === 'text' ? '#' : '◖◗'} {channel.name}
                      </Text>
                      {kind === 'text' && (
                        <Text style={styles.channelArrow} accessibilityElementsHidden>
                          →
                        </Text>
                      )}
                    </Pressable>
                    {state.data?.canDeleteChannels && (
                      <ServerButton
                        title="Eliminar"
                        accessibilityLabel={`Eliminar canal de ${kind === 'text' ? 'texto' : 'voz'} ${channel.name}`}
                        destructive
                        onPress={() => {
                          setConfirmation('');
                          setDeletingChannel(channel);
                        }}
                      />
                    )}
                  </View>
                ))}
            </View>
          ))}
          <Text style={styles.hint}>Las llamadas estarán disponibles próximamente.</Text>
        </>
      )}
    </ScrollView>
  );
}

export function ChannelRoute({
  serverId,
  channelId,
  messagesAdapter,
  back,
}: {
  serverId: string;
  channelId: string;
  messagesAdapter: ChannelMessagesAdapter;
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
        channelId={channelId}
        adapter={messagesAdapter}
        back={back}
      />
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <ServerButton title="Volver al servidor" onPress={back} />
      <ReadFeedback {...state} />
      {state.data && !channel && (
        <View style={styles.errorBox}>
          <Text accessibilityRole="alert" style={styles.error}>
            Este canal no está disponible.
          </Text>
        </View>
      )}
      {channel?.kind === 'voice' && (
        <View style={styles.errorBox}>
          <Text accessibilityRole="alert" style={styles.error}>
            Las llamadas de voz estarán disponibles próximamente.
          </Text>
        </View>
      )}
    </ScrollView>
  );
}

function ServerCard({
  server,
  open,
}: {
  server: { id: string; name: string };
  open: (id: string) => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Abrir ${server.name}`}
      onPress={() => open(server.id)}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}>
      <View style={styles.cover} accessible={false}>
        <Text style={styles.cardInitials}>{serverInitials(server.name)}</Text>
      </View>
      <View style={styles.cardBody}>
        <Text style={styles.cardName}>{server.name}</Text>
        <Text style={styles.hint}>Texto y voz</Text>
      </View>
      <Text style={styles.channelArrow} accessible={false}>
        ›
      </Text>
    </Pressable>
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
