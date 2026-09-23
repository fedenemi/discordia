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
} from '@discordia/shared';
import { ServerButton } from '../servers/ServerControls';
import { styles } from '../servers/styles';

type Props = Readonly<{
  serverName: string;
  serverId: string;
  channelName: string;
  channelId: string;
  adapter: ChannelMessagesAdapter;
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
  back,
}: Props) {
  const conversation = useChannelMessages(serverId, channelId, adapter);
  const remaining = CHANNEL_MESSAGE_MAX_LENGTH - [...conversation.draft].length;

  return (
    <KeyboardAvoidingView
      style={styles.body}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}>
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
            {conversation.status === 'error' && (
              <ServerButton title="Reintentar conexión" onPress={conversation.retry} />
            )}
          </View>
        )}

        {conversation.recoveredMessages > 0 && (
          <Text accessibilityLiveRegion="polite" style={styles.success}>
            {conversation.recoveredMessages === 1
              ? 'Recuperamos 1 mensaje enviado mientras estabas desconectado.'
              : `Recuperamos ${conversation.recoveredMessages} mensajes enviados mientras estabas desconectado.`}
          </Text>
        )}

        {Boolean(conversation.historyError) && (
          <View style={styles.errorBox}>
            <Text accessibilityRole="alert" style={styles.error}>
              {conversation.historyError}
            </Text>
            <ServerButton title="Reintentar historial" onPress={conversation.retry} />
          </View>
        )}

        <View
          accessibilityLabel={`Mensajes de ${channelName}`}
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
          {conversation.loadingHistory && conversation.messages.length === 0 ? (
            <Text accessibilityLiveRegion="polite" style={styles.messageHistoryStatus}>
              Cargando historial…
            </Text>
          ) : conversation.messages.length === 0 && !conversation.historyError ? (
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
            editable={!conversation.sending}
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
            disabled={conversation.sending || conversation.status !== 'connected'}
            onPress={() => void conversation.send()}
          />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
