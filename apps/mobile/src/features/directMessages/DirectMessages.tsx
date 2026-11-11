import { PublicProfileTrigger } from '../profile/ConnectedPublicProfile';
import { mobileAttachmentId } from '../../core/mobileMessageAttachments';
import { loadMobileConfig } from '../../core/config';
import {
  AttachmentDraftPreview,
  AttachmentPicker,
  MessageAttachments,
} from '../messages/Attachments';
import { ActivityTextInput as TextInput } from '../../components/ui/ActivityTextInput';
import { PrivateCallButton } from '../privateCalls/PrivateCallPanel';
import { useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  useAttachmentDraft,
  type DirectMessage,
  type DirectMessagesViewModel,
} from '@discordia/shared';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { Avatar } from '../../components/ui/Avatar';
import { ChannelHeader } from '../../components/ui/ChannelHeader';
import { Icon, IconButton } from '../../components/ui/Icon';
import { Sheet } from '../../components/ui/Sheet';
import { theme } from '../../components/ui/theme';
import { ServerButton } from '../servers/ServerControls';
import { styles } from '../servers/styles';
import { UserBlockSheet } from '../userBlocks/UserBlockSheet';

const labels = {
  connecting: 'Conectando…',
  connected: 'Conectado',
  disconnected: 'Desconectado',
  recovering: 'Recuperando mensajes…',
};

// Android keyboard coordinates are screen-relative. Match ChannelConversation adjustment.
const androidKeyboardGap = 12;

export function DirectMessages({
  model,
  topInset = 0,
  ownAvatarUrl,
}: {
  model: DirectMessagesViewModel;
  topInset?: number;
  ownAvatarUrl?: string | null;
}) {
  const attachments = useAttachmentDraft(
    model.selected?.userId ?? '',
    { recipient_id: model.selected?.userId ?? '' },
    () => loadMobileConfig().apiBaseUrl,
    mobileAttachmentId,
  );
  const send = () =>
    attachments.files.length && model.sendAttachments
      ? void attachments.send(model.draft, model.sendAttachments)
      : model.send();
  const [actionMessage, setActionMessage] = useState<DirectMessage | null>(null);
  const [deletingMessage, setDeletingMessage] = useState<DirectMessage | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [managingContact, setManagingContact] = useState(false);

  if (!model.selected) {
    return (
      <View style={styles.body}>
        <View style={styles.header}>
          <View style={styles.identity}>
            <Text accessibilityRole="header" style={styles.title}>
              Mensajes directos
            </Text>
            <Text
              accessibilityLiveRegion="polite"
              style={[
                styles.hint,
                model.connection === 'connected' && {
                  color: theme.colors.success,
                },
              ]}>
              {labels[model.connection]}
            </Text>
          </View>
        </View>

        <ScrollView
          style={styles.messageScroll}
          contentContainerStyle={[styles.content, { paddingBottom: 32 }]}>
          {model.error && (
            <View style={styles.errorBox}>
              <Text accessibilityRole="alert" style={styles.error}>
                {model.error}
              </Text>
              <ServerButton title="Reintentar" onPress={model.retry} />
            </View>
          )}

          {model.loadingConversations && (
            <Text accessibilityLiveRegion="polite" style={styles.hint}>
              Cargando conversaciones…
            </Text>
          )}

          {!model.loadingConversations && !model.conversations.length && (
            <View style={styles.messageEmpty}>
              <Text style={styles.messageEmptyIcon}>@</Text>
              <Text accessibilityRole="header" style={styles.subtitle}>
                Sin conversaciones
              </Text>
              <Text style={styles.text}>
                Todavía no tenés conversaciones. Elegí un miembro en un servidor para
                escribirle.
              </Text>
            </View>
          )}

          {model.conversations.map(conversation => (
            <Pressable
              key={conversation.id}
              accessibilityRole="button"
              accessibilityLabel={conversation.recipient.name}
              style={[styles.card, { alignItems: 'center', paddingVertical: 12 }]}
              onPress={() => model.select(conversation.recipient)}>
              <Avatar size={40} uri={conversation.recipient.avatarUrl} />
              <View style={styles.cardBody}>
                <Text style={[styles.subtitle, { fontSize: 16 }]}>
                  {conversation.recipient.name}
                </Text>
              </View>
              <Icon name="more" color={theme.colors.muted} size={18} />
            </Pressable>
          ))}

          {model.hasMoreConversations && (
            <ServerButton
              title="Cargar más conversaciones"
              disabled={model.loadingMore}
              onPress={model.loadMoreConversations}
            />
          )}
        </ScrollView>
      </View>
    );
  }

  const canSend =
    (Boolean(model.draft.trim()) || attachments.files.length > 0) &&
    !attachments.busy &&
    !model.pending &&
    !model.uncertain &&
    model.connection === 'connected';

  const canAct = !model.pending && !model.uncertain && model.connection === 'connected';

  return (
    <KeyboardAvoidingView
      style={styles.body}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={
        Platform.OS === 'android' ? topInset - androidKeyboardGap : 0
      }>
      <ChannelHeader
        name={model.selected.name}
        server="Mensajes directos"
        status={labels[model.connection]}
        connected={model.connection === 'connected'}
        back={model.back}
        action={
          <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
            <PublicProfileTrigger
              userId={model.selected.userId}
              label={`Ver perfil de ${model.selected.name}`}>
              Ver perfil
            </PublicProfileTrigger>
            <PrivateCallButton
              conversationId={model.conversationId}
              name={model.selected.name}
            />
            <IconButton
              icon="user"
              label={`Administrar contacto privado con ${model.selected.name}`}
              onPress={() => setManagingContact(true)}
            />
          </View>
        }
      />

      <ScrollView
        style={styles.messageScroll}
        contentContainerStyle={styles.messageScrollContent}
        keyboardShouldPersistTaps="handled">
        {model.error && (
          <View style={styles.errorBox}>
            <Text accessibilityRole="alert" style={styles.error}>
              {model.error}
            </Text>
            <ServerButton title="Reintentar" onPress={model.retry} />
          </View>
        )}

        {model.loadingHistory && (
          <Text accessibilityLiveRegion="polite" style={styles.hint}>
            Cargando historial…
          </Text>
        )}

        {model.hasMoreHistory && (
          <ServerButton
            title={model.loadingMore ? 'Cargando más mensajes…' : 'Cargar más mensajes'}
            disabled={model.loadingMore}
            onPress={model.loadMoreHistory}
          />
        )}

        {!model.loadingHistory && !model.messages.length && (
          <View style={styles.messageEmpty}>
            <Text style={styles.messageEmptyIcon}>@</Text>
            <Text accessibilityRole="header" style={styles.subtitle}>
              {model.selected.name}
            </Text>
            <Text style={styles.text}>
              Empezá la conversación con un mensaje directo.
            </Text>
          </View>
        )}

        {model.messages.map((message, index) => {
          const continued =
            index > 0 && model.messages[index - 1].author === message.author;
          const editing = editingMessageId === message.id;
          return (
            <View
              key={message.id}
              style={[
                styles.message,
                continued && { paddingTop: 2 },
                editing && { backgroundColor: '#282945' },
                message.own && styles.messageOwn,
              ]}>
              <View style={{ width: 32 }}>
                {!continued && (
                  <Avatar
                    size={32}
                    uri={message.own ? ownAvatarUrl : model.selected?.avatarUrl}
                  />
                )}
              </View>
              <Pressable
                style={styles.messageCopy}
                accessibilityLabel={continued ? message.author : undefined}
                onLongPress={() => {
                  if (message.own && canAct && !editing) {
                    setActionMessage(message);
                  }
                }}
                delayLongPress={350}>
                {!continued && <Text style={styles.messageAuthor}>{message.author}</Text>}
                {editing ? (
                  <View style={editorStyles.editor}>
                    <TextInput
                      accessibilityLabel="Editar mensaje"
                      autoFocus
                      multiline
                      value={editDraft}
                      onChangeText={setEditDraft}
                      style={[styles.input, editorStyles.input]}
                    />
                    <View style={editorStyles.actions}>
                      <IconButton
                        icon="check"
                        label="Guardar mensaje"
                        disabled={
                          (!editDraft.trim() && !message.attachments?.length) || !canAct
                        }
                        onPress={() => {
                          model.edit(message.id, editDraft);
                          setEditingMessageId(null);
                        }}
                      />
                      <IconButton
                        icon="close"
                        label="Cancelar edición"
                        onPress={() => setEditingMessageId(null)}
                      />
                    </View>
                  </View>
                ) : (
                  <View>
                    <Text style={styles.messageContent}>{message.content}</Text>
                    <MessageAttachments files={message.attachments} />
                  </View>
                )}

                {message.edited && <Text style={styles.hint}>editado</Text>}
                {message.pending && <Text style={styles.hint}>Enviando…</Text>}
              </Pressable>

              {message.own && !message.deleted && !message.pending && !editing && (
                <View style={actionStyles.trigger}>
                  <IconButton
                    icon="more"
                    label="Acciones del mensaje"
                    disabled={!canAct}
                    onPress={() => setActionMessage(message)}
                  />
                </View>
              )}
            </View>
          );
        })}
      </ScrollView>

      {model.uncertain && (
        <Text
          accessibilityLiveRegion="polite"
          style={[
            styles.hint,
            { textAlign: 'center', marginBottom: 4, marginHorizontal: 16 },
          ]}>
          No sabemos si se envió. Revisá el resultado antes de continuar.
        </Text>
      )}

      <View accessibilityLabel="Compositor de mensajes" style={styles.messageComposer}>
        <AttachmentDraftPreview draft={attachments} />
        <View style={styles.messageComposerRow}>
          <AttachmentPicker
            draft={attachments}
            disabled={model.pending || model.uncertain}
          />
          <TextInput
            accessibilityLabel={`Mensaje para ${model.selected.name}`}
            multiline
            readOnly={attachments.busy || attachments.locked}
            value={model.draft}
            onChangeText={model.setDraft}
            placeholder={`Escribí a ${model.selected.name}`}
            placeholderTextColor="#A6A6B8"
            style={[styles.input, styles.messageInput]}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Enviar mensaje"
            disabled={!canSend}
            style={[styles.messageSend, !canSend && { opacity: 0.4 }]}
            onPress={send}>
            <Icon name="send" color="#FFF" size={20} />
          </Pressable>
        </View>
      </View>

      {/* Message Options Bottom Sheet */}
      {actionMessage && (
        <Sheet title="Mensaje" close={() => setActionMessage(null)}>
          <Text numberOfLines={3} style={actionStyles.preview}>
            {actionMessage.content}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Editar mensaje"
            style={actionStyles.item}
            onPress={() => {
              setEditDraft(actionMessage.content);
              setEditingMessageId(actionMessage.id);
              setActionMessage(null);
            }}>
            <Icon name="edit" color={theme.colors.text} />
            <Text style={actionStyles.itemText}>Editar mensaje</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Eliminar mensaje"
            style={actionStyles.item}
            onPress={() => {
              setDeletingMessage(actionMessage);
              setActionMessage(null);
            }}>
            <Icon name="trash" color={theme.colors.danger} />
            <Text style={[actionStyles.itemText, { color: theme.colors.danger }]}>
              Eliminar mensaje
            </Text>
          </Pressable>
        </Sheet>
      )}

      {/* Message Deletion Confirmation Bottom Sheet */}
      {deletingMessage && (
        <Sheet
          title="Eliminar mensaje"
          close={() => setDeletingMessage(null)}
          locked={model.pending}>
          <Text style={actionStyles.copy}>
            Se eliminará para todos y no se podrá recuperar.
          </Text>
          <View style={actionStyles.actions}>
            <ServerButton
              title="Cancelar"
              disabled={model.pending}
              onPress={() => setDeletingMessage(null)}
            />
            <ServerButton
              title={model.pending ? 'Eliminando…' : 'Confirmar eliminación'}
              destructive
              disabled={!canAct}
              onPress={() => {
                model.delete(deletingMessage.id);
                setDeletingMessage(null);
              }}
            />
          </View>
        </Sheet>
      )}

      {managingContact && (
        <UserBlockSheet target={model.selected} close={() => setManagingContact(false)} />
      )}
    </KeyboardAvoidingView>
  );
}

const editorStyles = StyleSheet.create({
  editor: { gap: 8, marginTop: 4 },
  input: {
    minHeight: 48,
    maxHeight: 160,
    textAlignVertical: 'top',
    borderWidth: 0,
    backgroundColor: 'transparent',
    padding: 0,
    color: theme.colors.text,
    fontSize: 16,
    lineHeight: 23,
  },
  actions: { flexDirection: 'row', gap: 6, justifyContent: 'flex-end' },
});

const actionStyles = StyleSheet.create({
  trigger: { position: 'absolute', right: -4, top: 4 },
  preview: {
    color: theme.colors.muted,
    fontSize: 14,
    lineHeight: 21,
    borderLeftWidth: 2,
    borderColor: theme.colors.border,
    paddingLeft: 12,
    marginBottom: 12,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 48,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: theme.colors.raised,
    marginBottom: 8,
  },
  itemText: { color: theme.colors.text, fontSize: 15, fontWeight: '600' },
  copy: { color: theme.colors.muted, fontSize: 15, lineHeight: 22 },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 8,
    marginTop: 16,
  },
});
