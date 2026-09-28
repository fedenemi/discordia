import * as Crypto from 'expo-crypto';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  CHANNEL_MESSAGE_MAX_LENGTH,
  useChannelMessages,
  type ChannelMessagesAdapter,
  type ChannelConnectionStatus,
  type UnreadAdapter,
} from '@discordia/shared';
import { ServerButton } from '../servers/ServerControls';
import { styles } from '../servers/styles';
import { useViewedReadProgress } from './useViewedReadProgress';

type Props = Readonly<{
  serverName: string;
  serverId: string;
  channelName: string;
  channelTopic?: string;
  channelId: string;
  adapter: ChannelMessagesAdapter;
  unreadAdapter?: UnreadAdapter;
  back: () => void;
}>;

const statusText: Record<ChannelConnectionStatus, string> = {
  connecting: 'Conectando…',
  connected: 'Conectado',
  error: 'Sin conexión',
  closed: 'Desconectado',
};

export function ChannelConversation({
  serverName,
  serverId,
  channelName,
  channelTopic,
  channelId,
  adapter,
  unreadAdapter,
  back,
}: Props) {
  const conversation = useChannelMessages(
    serverId,
    channelId,
    adapter,
    Crypto.randomUUID,
  );
  const read = useViewedReadProgress({
    serverId,
    channelId,
    contiguousSequence: conversation.contiguousSequence,
    adapter: unreadAdapter,
  });
  return (
    <KeyboardAvoidingView
      style={styles.body}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View
        accessibilityLabel={`Cabecera del canal #${channelName}`}
        style={styles.messageCompactHeader}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Volver a ${serverName}`}
          onPress={back}
          style={({ pressed }) => [styles.messageCompactBack, pressed && styles.pressed]}>
          <Text style={styles.messageCompactBackText}>‹ Volver</Text>
        </Pressable>
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          style={styles.messageCompactTitle}>
          # {channelName}
        </Text>
      </View>
      <ScrollView
        automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.messageScrollContent}
        onLayout={read.onViewportLayout}
        onScroll={event => read.onScroll(event.nativeEvent.contentOffset.y)}
        scrollEventThrottle={16}
        style={styles.messageScroll}>
        <View style={styles.messageHeading}>
          <View style={styles.messageHeadingCopy}>
            {channelTopic ? <Text style={styles.text}>{channelTopic}</Text> : null}
          </View>
          <Text
            accessibilityLiveRegion="polite"
            style={[
              styles.messageStatus,
              conversation.status === 'connected' && styles.messageStatusConnected,
              conversation.status === 'error' && styles.messageStatusError,
            ]}>
            {statusText[conversation.status]}
          </Text>
        </View>

        {Boolean(conversation.error) && (
          <View style={styles.errorBox}>
            <Text accessibilityRole="alert" style={styles.error}>
              {conversation.error}
            </Text>
            {conversation.status === 'error' && !conversation.forbidden && (
              <ServerButton title="Reintentar conexión" onPress={conversation.retry} />
            )}
          </View>
        )}

        {adapter.loadHistory &&
          !conversation.historyReady &&
          !conversation.historyError && (
            <Text accessibilityLiveRegion="polite" style={styles.hint}>
              Cargando historial…
            </Text>
          )}

        {Boolean(conversation.historyError) && (
          <View style={styles.errorBox}>
            <Text accessibilityRole="alert" style={styles.error}>
              {conversation.historyError}
            </Text>
            <ServerButton
              title="Reintentar historial"
              onPress={() => void conversation.retryHistory()}
            />
          </View>
        )}

        {Boolean(read.error) && (
          <View style={styles.errorBox}>
            <Text accessibilityRole="alert" style={styles.error}>
              {read.error}
            </Text>
            <ServerButton title="Reintentar marcado como leído" onPress={read.retry} />
          </View>
        )}

        <View
          accessibilityLabel={`Mensajes de ${channelName}`}
          onLayout={read.onListLayout}
          style={styles.messageList}>
          {conversation.hasPrevious && (
            <ServerButton
              title={
                conversation.loadingHistory
                  ? 'Cargando mensajes anteriores…'
                  : 'Cargar mensajes anteriores'
              }
              disabled={conversation.loadingHistory}
              onPress={() => void conversation.loadPrevious()}
            />
          )}
          {conversation.messages.length === 0 &&
          adapter.loadHistory &&
          !conversation.historyReady ? null : conversation.messages.length === 0 ? (
            <View style={styles.messageEmpty}>
              <Text style={styles.messageEmptyIcon}>#</Text>
              <Text accessibilityRole="header" style={styles.subtitle}>
                Este canal recién empieza
              </Text>
              <Text style={styles.text}>
                Mandá el primer mensaje y abrí la conversación.
              </Text>
            </View>
          ) : (
            conversation.messages.map(message => (
              <View
                key={message.id}
                onLayout={event => read.onMessageLayout(message.sequence, event)}
                style={[styles.message, message.own && styles.messageOwn]}>
                <View style={styles.messageAvatar} accessible={false}>
                  <Text style={styles.messageAvatarText}>
                    {message.own ? 'VO' : 'MI'}
                  </Text>
                </View>
                <View style={styles.messageCopy}>
                  <Text style={styles.messageAuthor}>
                    {message.own ? 'Vos' : 'Miembro'}
                  </Text>
                  <Text style={styles.messageContent}>{message.content}</Text>
                </View>
              </View>
            ))
          )}
        </View>
      </ScrollView>

      <View accessibilityLabel="Compositor de mensajes" style={styles.messageComposer}>
        <Text nativeID="channel-message-label" style={styles.fieldLabel}>
          Mensaje para #{channelName}
        </Text>
        <View style={styles.messageComposerRow}>
          <TextInput
            accessibilityLabel={`Mensaje para #${channelName}`}
            accessibilityLabelledBy="channel-message-label"
            accessibilityHint={`Hasta ${CHANNEL_MESSAGE_MAX_LENGTH} caracteres`}
            multiline
            editable={!conversation.sending && !conversation.forbidden}
            value={conversation.draft}
            onChangeText={conversation.setDraft}
            placeholder={`Escribí en #${channelName}`}
            placeholderTextColor="#A6A6B8"
            style={[
              styles.input,
              styles.messageInput,
              Boolean(conversation.draftError) && styles.invalid,
            ]}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Enviar mensaje"
            accessibilityHint={`Enviar a #${channelName}`}
            accessibilityState={{
              disabled:
                conversation.sending ||
                conversation.forbidden ||
                conversation.status !== 'connected',
              busy: conversation.sending,
            }}
            disabled={
              conversation.sending ||
              conversation.forbidden ||
              conversation.status !== 'connected'
            }
            onPress={() => void conversation.send()}
            style={({ pressed }) => [
              styles.messageSend,
              (conversation.sending ||
                conversation.forbidden ||
                conversation.status !== 'connected') &&
                styles.disabled,
              pressed && styles.pressed,
            ]}>
            <Text accessibilityElementsHidden style={styles.messageSendIcon}>
              ➤
            </Text>
          </Pressable>
        </View>
        {Boolean(conversation.draftError) && (
          <Text accessibilityRole="alert" style={styles.error}>
            {conversation.draftError}
          </Text>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}
