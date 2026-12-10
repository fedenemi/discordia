import {
  channelSendNotice,
  customEmojiLookup,
  useActionToastMessage,
  useChannelAuthorSummaries,
  useChannelMessages,
  useChannelReadProgress,
  useCustomEmojis,
  useMentionOptions,
  useMessageMentionNames,
  usePresence,
  type ChannelMessage,
  type CustomEmoji,
  type ServerChannel,
  type ServerDetail,
} from '@discordia/shared';
import * as Crypto from 'expo-crypto';
import { useMemo, useState } from 'react';
import { KeyboardAvoidingView, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';

import { PressableScale } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { haptic } from '../../platform/haptics';
import {
  channelMessagesAdapter,
  readMentionOptions,
  readProfileNames,
  readProfileSummaries,
  serversAdapter,
} from '../../platform/services';
import { useForeground } from '../../platform/useForeground';
import { useWorkspaceNavigation } from '../../shell/navigation';
import { Notice } from '../servers/ServerPanes';
import { Composer, type Chat } from './Composer';
import { MessageList } from './MessageList';
import {
  DeleteMessageSheet,
  EditBar,
  MessageActionsSheet,
  ReportMessageSheet,
  useMessageReport,
} from './MessageSheets';

const NO_EMOJIS: readonly CustomEmoji[] = [];

type StripProps = { text: string; tone: 'info' | 'danger'; onRetry?: () => void };

/** One-line state above the composer: connecting, failed, or a stuck reaction. */
function Strip({ text, tone, onRetry }: StripProps) {
  const { colors, spacing, fontSize } = useTheme();
  return (
    <Animated.View
      entering={FadeIn.duration(140)}
      exiting={FadeOut.duration(100)}
      accessibilityLiveRegion="polite"
      style={[
        styles.strip,
        {
          gap: spacing.sm,
          paddingHorizontal: spacing.md,
          paddingVertical: spacing.xs,
          backgroundColor: colors.surface3,
        },
      ]}>
      <Text
        numberOfLines={2}
        style={{
          flex: 1,
          color: tone === 'danger' ? colors.danger : colors.textMuted,
          fontSize: fontSize('caption'),
        }}>
        {text}
      </Text>
      {onRetry ? (
        <PressableScale accessibilityRole="button" hitSlop={8} onPress={onRetry}>
          <Text style={{ color: colors.accent, fontWeight: '700' }}>Reintentar</Text>
        </PressableScale>
      ) : null}
    </Animated.View>
  );
}

/** Connection and reaction problems that need the user's attention. */
function StatusStrips({ chat }: { chat: Chat }) {
  const operation = chat.reactionOperation;
  return (
    <>
      {chat.status === 'connecting' ? <Strip tone="info" text="Conectando…" /> : null}
      {chat.status === 'error' || chat.status === 'closed' ? (
        <Strip
          tone="danger"
          text={chat.error || 'Se perdió la conexión con el canal.'}
          onRetry={chat.retry}
        />
      ) : null}
      {operation?.error ? (
        <Strip
          tone="danger"
          text={operation.error}
          onRetry={operation.uncertain ? () => void chat.retryReaction() : undefined}
        />
      ) : null}
    </>
  );
}

type Scope = { serverId: string; channelId: string };

/**
 * Everything needed to draw messages that the message hook does not own:
 * author profiles, names for approved mentions, and the server's emoji catalog.
 * Each is a best-effort read; a missing name falls back to a neutral label and
 * a missing emoji to its `:name:` text, so history is always readable.
 */
function useRenderData({ serverId, channelId }: Scope, messages: Chat['messages']) {
  const foreground = useForeground();
  const authors = useChannelAuthorSummaries(
    serverId,
    channelId,
    messages,
    readProfileSummaries,
  );
  const roles = useMentionOptions(serverId, channelId, 'role', readMentionOptions);
  const mentionNames = useMessageMentionNames(
    serverId,
    channelId,
    messages,
    readProfileNames,
    roles.options,
  );
  const catalog = useCustomEmojis(serverId, serversAdapter.customEmojis, foreground);
  const emojis = catalog.catalog?.emojis ?? NO_EMOJIS;
  const context = useMemo(
    () => ({ mentionNames, emojis: customEmojiLookup(emojis) }),
    [mentionNames, emojis],
  );
  return { authors, emojis, context };
}

/** Presence is observed only for the authors of the newest messages. */
const PRESENCE_WINDOW = 40;

function recentAuthors(messages: Chat['messages']): string[] {
  return [...new Set(messages.slice(-PRESENCE_WINDOW).map(message => message.authorId))];
}

export type ConversationProps = {
  detail: ServerDetail;
  channel: ServerChannel;
  /** Re-reads navigation after the server reports a permission change. */
  onRefreshNavigation: () => void;
};

/**
 * One text channel: live history, the composer and the message sheets. The
 * shared hook owns the socket, the history cursor, drafts and every write; this
 * component adds what is visual (grouping, sheets, strips) and reports read
 * progress while the newest message is actually on screen.
 */
export function Conversation({
  detail,
  channel,
  onRefreshNavigation,
}: ConversationProps) {
  const scope = { serverId: detail.id, channelId: channel.id };
  const foreground = useForeground();
  const chat = useChannelMessages(
    scope.serverId,
    scope.channelId,
    channelMessagesAdapter,
    Crypto.randomUUID,
    {
      canManageMessages: detail.canManageMessages === true,
      refreshNavigation: onRefreshNavigation,
    },
  );
  const [atBottom, setAtBottom] = useState(true);
  const [selectedId, setSelectedId] = useState<string>();
  const report = useMessageReport(scope.serverId, onRefreshNavigation);
  const render = useRenderData(scope, chat.messages);
  const navigation = useWorkspaceNavigation();
  const presence = usePresence(recentAuthors(chat.messages));
  useChannelReadProgress(
    scope.serverId,
    scope.channelId,
    chat.contiguousSequence,
    foreground && atBottom,
  );
  useActionToastMessage(chat.messageFeedback || chat.editFeedback);
  useActionToastMessage(report.notice, 'success');

  // The pane starts below the status bar, which the keyboard frame ignores.
  const insets = useSafeAreaInsets();
  if (chat.forbidden) return <Notice text="No tenés permiso para ver este canal." />;
  const selected = chat.messages.find(message => message.id === selectedId);
  return (
    <KeyboardAvoidingView
      behavior="padding"
      keyboardVerticalOffset={insets.top}
      style={styles.fill}>
      <MessageList
        messages={chat.messages}
        authors={render.authors}
        context={render.context}
        history={{
          hasPrevious: chat.hasPrevious,
          loading: chat.loadingHistory,
          error: chat.historyError,
          onLoadPrevious: () => void chat.loadPrevious(),
          onRetry: () => void chat.retryHistory(),
        }}
        canReact={chat.canReact}
        onReact={(message, emoji) => {
          haptic('tap');
          void chat.reactToMessage(message.id, emoji);
        }}
        onActions={(message: ChannelMessage) => setSelectedId(message.id)}
        onAuthor={navigation.openProfile}
        statuses={presence.statuses}
        onAtBottomChange={setAtBottom}
      />
      <StatusStrips chat={chat} />
      {chat.editing ? (
        <EditBar chat={chat} />
      ) : (
        <Composer
          {...scope}
          chat={chat}
          emojis={render.emojis}
          placeholder={`Mensaje en #${channel.name}`}
          sendNotice={channelSendNotice(detail, channel)}
        />
      )}
      <MessageActionsSheet
        message={selected}
        chat={chat}
        emojis={render.emojis}
        canReport={report.available}
        onClose={() => setSelectedId(undefined)}
        onReport={message =>
          report.select(
            { type: 'message', channelId: message.channelId, messageId: message.id },
            'Mensaje',
          )
        }
      />
      <DeleteMessageSheet chat={chat} />
      <ReportMessageSheet report={report} />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  strip: { flexDirection: 'row', alignItems: 'center' },
});
