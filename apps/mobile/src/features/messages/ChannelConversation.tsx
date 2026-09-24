import { useRef, useState } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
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
} from '@discordia/shared';
import { ServerButton } from '../servers/ServerControls';
import { styles as serverStyles } from '../servers/styles';
import { messageStyles } from './styles';

const styles = { ...serverStyles, ...messageStyles };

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
  const scroll = useRef<ScrollView>(null);
  const pinned = useRef(true);
  const offset = useRef(0);
  const contentHeight = useRef(0);
  const olderPage = useRef<{ firstId?: string; height: number; offset: number } | null>(
    null,
  );
  const [inputHeight, setInputHeight] = useState(44);
  const insets = useSafeAreaInsets();
  const followBottom = () => {
    if (pinned.current) scroll.current?.scrollToEnd({ animated: false });
  };
  const remaining = CHANNEL_MESSAGE_MAX_LENGTH - [...conversation.draft].length;

  return (
    <KeyboardAvoidingView
      style={styles.body}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={Platform.OS === 'ios' ? insets.top : 0}>
      <View style={styles.messageHeading}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Volver a ${serverName}`}
          onPress={back}
          style={styles.backButton}>
          <Text style={styles.backIcon}>‹</Text>
        </Pressable>
        <View style={styles.messageHeadingCopy}>
          <Text accessibilityRole="header" numberOfLines={2} style={styles.channelTitle}>
            # {channelName}
          </Text>
          <Text style={styles.hint} numberOfLines={1}>
            {serverName}
          </Text>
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

      {(Boolean(conversation.error) ||
        Boolean(conversation.historyError) ||
        conversation.recoveredMessages > 0) && (
        <ScrollView
          style={styles.messageFeedback}
          contentContainerStyle={styles.feedbackContent}
          keyboardShouldPersistTaps="handled">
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
        </ScrollView>
      )}
      <ScrollView
        ref={scroll}
        style={styles.body}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={styles.messageScroll}
        onLayout={followBottom}
        onContentSizeChange={(_, height) => {
          // Prepending changes content height, not the message the reader chose to view.
          const anchor = olderPage.current;
          if (anchor && anchor.firstId !== conversation.messages[0]?.id) {
            scroll.current?.scrollTo({
              y: anchor.offset + height - anchor.height,
              animated: false,
            });
            olderPage.current = null;
          } else {
            followBottom();
          }
          contentHeight.current = height;
        }}
        scrollEventThrottle={16}
        onScroll={({
          nativeEvent: { contentOffset, contentSize, layoutMeasurement },
        }) => {
          offset.current = contentOffset.y;
          pinned.current =
            contentSize.height - contentOffset.y - layoutMeasurement.height < 48;
        }}>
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
              onPress={() => {
                pinned.current = false;
                olderPage.current = {
                  firstId: conversation.messages[0]?.id,
                  height: contentHeight.current,
                  offset: offset.current,
                };
                void conversation.loadPrevious();
              }}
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
      </ScrollView>
      <View style={styles.messageComposer}>
        <View style={styles.composerRow}>
          <TextInput
            accessibilityLabel={`Mensaje para #${channelName}`}
            accessibilityHint={`Hasta ${CHANNEL_MESSAGE_MAX_LENGTH} caracteres`}
            multiline
            onContentSizeChange={({ nativeEvent }) =>
              setInputHeight(Math.max(44, Math.min(112, nativeEvent.contentSize.height)))
            }
            editable={!conversation.sending}
            value={conversation.draft}
            onChangeText={conversation.setDraft}
            placeholder={`Escribí en #${channelName}`}
            placeholderTextColor="#A6A6B8"
            style={[
              styles.input,
              styles.composerInput,
              { height: inputHeight },
              Boolean(conversation.draftError) && styles.invalid,
            ]}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={conversation.sending ? 'Enviando…' : 'Enviar mensaje'}
            accessibilityState={{
              disabled: conversation.sending || conversation.status !== 'connected',
            }}
            disabled={conversation.sending || conversation.status !== 'connected'}
            onPress={() => void conversation.send()}
            style={({ pressed }) => [
              styles.sendButton,
              (conversation.sending || conversation.status !== 'connected') &&
                styles.disabled,
              pressed && styles.pressed,
            ]}>
            <Text style={styles.sendIcon}>{conversation.sending ? '…' : '↑'}</Text>
          </Pressable>
        </View>
        {Boolean(conversation.draftError) && (
          <Text accessibilityRole="alert" style={styles.error}>
            {conversation.draftError}
          </Text>
        )}
        <Text style={[styles.hint, remaining < 0 && styles.messageCountOver]}>
          {Math.max(0, remaining)} caracteres disponibles
        </Text>
      </View>
    </KeyboardAvoidingView>
  );
}
