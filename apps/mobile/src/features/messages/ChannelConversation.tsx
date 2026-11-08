import { MotionView } from '../../components/ui/MotionView';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { Avatar } from '../../components/ui/Avatar';
import { ChannelHeader } from '../../components/ui/ChannelHeader';
import { Icon } from '../../components/ui/Icon';
import { getMobileProfileNamesReader } from '../../core/mobileProfileNamesReader';
import { MessageEditor } from './MessageEditor';
import { ReactionChips } from './MessageReactions';
import { MessageActions, MessageDialogs } from './MessageActions';
import * as Crypto from 'expo-crypto';
import { useEffect, useRef, useState, type ReactNode } from 'react';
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
  useChannelAuthorNames,
  useChannelAuthorSummaries,
  refreshProfileSummaries,
  useAuthSession,
  useOptionalUserBlocks,
  useModerationReportSubmission,
  type ChannelMessagesAdapter,
  type ChannelConnectionStatus,
  type UnreadAdapter,
  type ProfileNamesReader,
  type ProfileSummariesReader,
  type ModerationAdapter,
} from '@discordia/shared';
import { ServerButton } from '../servers/ServerControls';
import { styles } from '../servers/styles';
import { useViewedReadProgress } from './useViewedReadProgress';
import { useMessageKeyboard } from './useMessageKeyboard';
import { UserBlockSheet, type UserBlockTarget } from '../userBlocks/UserBlockSheet';

type Props = Readonly<{
  headerAction?: ReactNode;
  serverName: string;
  banner?: ReactNode;
  serverId: string;
  channelName: string;
  channelTopic?: string;
  channelId: string;
  adapter: ChannelMessagesAdapter;
  unreadAdapter?: UnreadAdapter;
  canManageMessages?: boolean;
  refreshNavigation?: () => void;
  back: () => void;
  topInset?: number;
  observeReading?: () => void;
  ownAvatarUrl?: string | null;
  profileNamesReader?: ProfileNamesReader;
  profileSummariesReader?: ProfileSummariesReader;
  moderationAdapter?: ModerationAdapter;
}>;

const statusText: Record<ChannelConnectionStatus, string> = {
  connecting: 'Conectando',
  connected: 'Conectado',
  closed: 'Desconectado',
  error: 'Sin conexión',
};

// Android keyboard coordinates are screen-relative, while this view begins
// inside ServersScreen's safe area. Preserve the existing composer margin
// adjustment after translating the keyboard boundary into the content origin.
const androidKeyboardGap = 12;

export function ChannelConversation({
  headerAction,
  banner,
  serverName,
  serverId,
  channelName,
  channelTopic,
  channelId,
  adapter,
  unreadAdapter,
  canManageMessages = false,
  refreshNavigation,
  back,
  topInset = 0,
  observeReading,
  ownAvatarUrl,
  profileNamesReader,
  profileSummariesReader,
  moderationAdapter,
}: Props) {
  const messagesScroll = useRef<ScrollView>(null);
  const { user } = useAuthSession();
  const userBlocks = useOptionalUserBlocks();
  const [blockTarget, setBlockTarget] = useState<UserBlockTarget | null>(null);
  const [contactNotice, setContactNotice] = useState('');
  const report = useModerationReportSubmission(
    serverId,
    moderationAdapter,
    Crypto.randomUUID,
    refreshNavigation,
  );
  const conversation = useChannelMessages(
    serverId,
    channelId,
    adapter,
    Crypto.randomUUID,
    { canManageMessages, refreshNavigation },
  );
  const previouslyConnected = useRef(false);
  useEffect(() => {
    if (conversation.status !== 'connected') return;
    if (previouslyConnected.current) refreshProfileSummaries();
    previouslyConnected.current = true;
  }, [conversation.status]);

  const defaultNamesReader = getMobileProfileNamesReader();
  const effectiveSummariesReader =
    profileSummariesReader ??
    profileNamesReader?.readSummaries ??
    (profileNamesReader ? undefined : defaultNamesReader?.readSummaries);
  const effectiveNamesReader =
    profileNamesReader ?? (effectiveSummariesReader ? undefined : defaultNamesReader);

  const authorProfiles = useChannelAuthorSummaries(
    serverId,
    channelId,
    conversation.messages,
    effectiveSummariesReader,
  );
  const authorNames = useChannelAuthorNames(
    serverId,
    channelId,
    conversation.messages,
    effectiveNamesReader,
  );
  const overLimit = [...conversation.draft].length > CHANNEL_MESSAGE_MAX_LENGTH;
  const read = useViewedReadProgress({
    serverId,
    channelId,
    contiguousSequence: conversation.contiguousSequence,
    adapter: unreadAdapter,
  });
  const keyboard = useMessageKeyboard(
    JSON.stringify([serverId, channelId]),
    conversation.editing?.messageId,
    messagesScroll,
  );

  return (
    <KeyboardAvoidingView
      onTouchStart={observeReading}
      style={styles.body}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={
        Platform.OS === 'android' ? topInset - androidKeyboardGap : 0
      }>
      {banner}
      <ChannelHeader
        action={headerAction}
        name={channelName}
        topic={channelTopic}
        server={serverName}
        status={statusText[conversation.status]}
        connected={conversation.status === 'connected'}
        back={back}
      />
      <ScrollView
        ref={messagesScroll}
        automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.messageScrollContent}
        onLayout={event => {
          read.onViewportLayout(event);
          keyboard.onViewportLayout();
        }}
        onScrollBeginDrag={observeReading}
        onScroll={event => read.onScroll(event.nativeEvent.contentOffset.y)}
        scrollEventThrottle={16}
        style={styles.messageScroll}>
        {Boolean(conversation.error) && (
          <View style={styles.errorBox}>
            <Text accessibilityRole="alert" style={styles.error}>
              {conversation.error}
            </Text>
            {(conversation.status === 'error' || conversation.forbidden) && (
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
          onLayout={event => {
            read.onListLayout(event);
            keyboard.onListLayout(event);
          }}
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
            conversation.messages.map((message, index) => {
              const continued =
                index > 0 &&
                conversation.messages[index - 1].authorId === message.authorId;
              const author = message.own
                ? (user?.displayName ?? 'Vos')
                : (authorProfiles.get(message.authorId)?.displayName ??
                  authorNames.get(message.authorId) ??
                  'Miembro');
              const avatarUrl =
                authorProfiles.get(message.authorId)?.avatarUrl ??
                (message.own ? ownAvatarUrl : null);
              const editing = conversation.editing?.messageId === message.id;
              return (
                <MotionView
                  distance={0}
                  key={message.id}
                  onLayout={event => {
                    read.onMessageLayout(message.sequence, event);
                    keyboard.onMessageLayout(message.id, event);
                  }}
                  style={[
                    styles.message,
                    continued && { paddingTop: 2 },
                    editing && { backgroundColor: '#282945' },
                  ]}>
                  <View style={{ width: 32 }}>
                    {!continued && <Avatar size={32} uri={avatarUrl} />}
                  </View>
                  <Pressable
                    style={styles.messageCopy}
                    accessibilityLabel={continued ? author : undefined}
                    onLongPress={() =>
                      conversation.openMessageActions(
                        message,
                        Boolean(!message.own || conversation.canReact),
                      )
                    }
                    delayLongPress={350}>
                    {!continued && <Text style={styles.messageAuthor}>{author}</Text>}
                    {editing ? (
                      <MessageEditor conversation={conversation} />
                    ) : (
                      <Text style={styles.messageContent}>{message.content}</Text>
                    )}
                    {message.editedAt && <Text style={styles.hint}>editado</Text>}
                    <ReactionChips message={message} conversation={conversation} />
                  </Pressable>
                  <MessageActions
                    message={message}
                    conversation={conversation}
                    contactAvailable={Boolean(userBlocks)}
                    reportAvailable={report.available}
                  />
                </MotionView>
              );
            })
          )}
        </View>
      </ScrollView>

      {Boolean(conversation.reactionOperation?.error) && (
        <View>
          <Text accessibilityLiveRegion="polite" style={styles.hint}>
            {conversation.reactionOperation?.error}
          </Text>
          {!conversation.reactionOperation?.recovering && (
            <ServerButton
              title="Reintentar reacción"
              onPress={() => void conversation.retryReaction()}
            />
          )}
        </View>
      )}
      {(conversation.messageFeedback || conversation.editFeedback) && (
        <Text accessibilityLiveRegion="polite" style={styles.hint}>
          {conversation.messageFeedback || conversation.editFeedback}
        </Text>
      )}
      {contactNotice && (
        <Text accessibilityLiveRegion="polite" style={styles.hint}>
          {contactNotice}
        </Text>
      )}
      {report.notice && (
        <Text accessibilityLiveRegion="polite" style={styles.hint}>
          {report.notice}
        </Text>
      )}
      <MessageDialogs
        conversation={conversation}
        authorProfiles={authorProfiles}
        report={report}
        manageContact={
          userBlocks
            ? message => {
                setContactNotice('');
                setBlockTarget({
                  userId: message.authorId,
                  name:
                    authorProfiles.get(message.authorId)?.displayName ??
                    authorNames.get(message.authorId) ??
                    'Usuario',
                });
              }
            : undefined
        }
      />
      {blockTarget && userBlocks && (
        <UserBlockSheet
          target={blockTarget}
          close={() => setBlockTarget(null)}
          changed={blocked => {
            setContactNotice(
              blocked
                ? `Bloqueaste a ${blockTarget.name}. No podrá iniciar contacto privado; los canales del servidor no cambian.`
                : `Desbloqueaste a ${blockTarget.name}. Puede volver a iniciar contacto privado.`,
            );
          }}
        />
      )}
      <View accessibilityLabel="Compositor de mensajes" style={styles.messageComposer}>
        <View style={styles.messageComposerRow}>
          <TextInput
            accessibilityLabel={`Mensaje para #${channelName}`}
            accessibilityHint={`Hasta ${CHANNEL_MESSAGE_MAX_LENGTH} caracteres`}
            multiline
            readOnly={conversation.sending}
            editable={
              !conversation.forbidden &&
              !conversation.editing?.saving &&
              !conversation.deleting?.pending
            }
            value={conversation.draft}
            onChangeText={conversation.setDraft}
            placeholder={`Escribí en #${channelName}`}
            placeholderTextColor="#A6A6B8"
            style={[
              styles.input,
              styles.messageInput,
              (overLimit || Boolean(conversation.draftError)) && styles.invalid,
            ]}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Enviar mensaje"
            accessibilityHint={`Enviar a #${channelName}`}
            accessibilityState={{
              disabled:
                overLimit ||
                !conversation.draft.trim() ||
                conversation.sending ||
                conversation.editing?.saving ||
                conversation.deleting?.pending ||
                conversation.forbidden ||
                conversation.status !== 'connected',
              busy: conversation.sending,
            }}
            disabled={
              overLimit ||
              !conversation.draft.trim() ||
              conversation.sending ||
              conversation.editing?.saving ||
              conversation.deleting?.pending ||
              conversation.forbidden ||
              conversation.status !== 'connected'
            }
            onPress={() => {
              void conversation.send().finally(keyboard.afterSend);
            }}
            style={({ pressed }) => [
              styles.messageSend,
              (overLimit ||
                !conversation.draft.trim() ||
                conversation.sending ||
                conversation.editing?.saving ||
                conversation.deleting?.pending ||
                conversation.forbidden ||
                conversation.status !== 'connected') &&
                styles.disabled,
              pressed && styles.pressed,
            ]}>
            <Icon name="send" color="#FFFFFF" size={20} />
          </Pressable>
        </View>
        {(overLimit || Boolean(conversation.draftError)) && (
          <Text accessibilityRole="alert" style={styles.error}>
            {overLimit
              ? `Hasta ${CHANNEL_MESSAGE_MAX_LENGTH} caracteres.`
              : conversation.draftError}
          </Text>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}
