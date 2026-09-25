import * as Crypto from 'expo-crypto';
import {
  KeyboardAvoidingView,
  Platform,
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
  const remaining = CHANNEL_MESSAGE_MAX_LENGTH - [...conversation.draft].length;

  return (
    <KeyboardAvoidingView
      style={styles.body}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
        onLayout={read.onViewportLayout}
        onScroll={event => read.onScroll(event.nativeEvent.contentOffset.y)}
        scrollEventThrottle={16}>
        <ServerButton title={`Volver a ${serverName}`} onPress={back} />

        <View style={styles.messageHeading}>
          <View style={styles.messageHeadingCopy}>
            <Text style={styles.eyebrow}>CANAL DE TEXTO</Text>
            <Text accessibilityRole="header" style={styles.title}>
              # {channelName}
            </Text>
            <Text style={styles.text}>Conversá con las personas de {serverName}.</Text>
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

        <View style={styles.messageComposer}>
          <Text nativeID="channel-message-label" style={styles.fieldLabel}>
            Mensaje para #{channelName}
          </Text>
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
              styles.textarea,
              Boolean(conversation.draftError) && styles.invalid,
            ]}
          />
          {Boolean(conversation.draftError) && (
            <Text accessibilityRole="alert" style={styles.error}>
              {conversation.draftError}
            </Text>
          )}
          <Text style={[styles.hint, remaining < 0 && styles.messageCountOver]}>
            {Math.max(0, remaining)} caracteres disponibles
          </Text>
          <ServerButton
            title={conversation.sending ? 'Enviando…' : 'Enviar mensaje'}
            primary
            disabled={
              conversation.sending ||
              conversation.forbidden ||
              conversation.status !== 'connected'
            }
            onPress={() => void conversation.send()}
          />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
