import {
  reactionKey,
  reactionLabel,
  type ChannelMessage,
  type ChannelReaction,
  type PresenceStatus,
  type ProfileSummary,
  type ReactionEmoji,
} from '@discordia/shared';
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import Animated, { FadeInDown, ZoomIn, useReducedMotion } from 'react-native-reanimated';

import { Avatar, Button, PressableScale } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { MessageAttachments, MessageText, type RenderContext } from './MessageContent';
import { buildConversationRows, timeLabel, type ConversationRow } from './messageModel';

const AVATAR = 32;
/** Offsets below this count as "at the newest message" in the inverted list. */
const BOTTOM_SLACK = 48;

function DaySeparator({ label }: { label: string }) {
  const { colors, spacing, fontSize } = useTheme();
  return (
    <View style={[styles.day, { gap: spacing.sm, paddingVertical: spacing.sm }]}>
      <View style={[styles.rule, { backgroundColor: colors.border }]} />
      <Text
        style={{
          color: colors.textFaint,
          fontSize: fontSize('caption'),
          fontWeight: '700',
        }}>
        {label}
      </Text>
      <View style={[styles.rule, { backgroundColor: colors.border }]} />
    </View>
  );
}

type ReactionProps = {
  reaction: ChannelReaction;
  emojiUrl?: string;
  disabled: boolean;
  onPress: () => void;
};

/** One reaction with its count; highlighted when the user is among them. */
function ReactionChip({ reaction, emojiUrl, disabled, onPress }: ReactionProps) {
  const { colors, radius, spacing, fontSize } = useTheme();
  const reduced = useReducedMotion();
  const [failedUri, setFailedUri] = useState<string>();
  const label = reactionLabel(reaction.emoji);
  const showImage = Boolean(emojiUrl && failedUri !== emojiUrl);
  return (
    <Animated.View entering={reduced ? undefined : ZoomIn.springify().damping(12)}>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${reaction.count}`}
        accessibilityState={{ selected: reaction.reactedByMe, disabled }}
        disabled={disabled}
        onPress={onPress}
        style={[
          styles.reaction,
          {
            gap: spacing.xs,
            paddingHorizontal: spacing.sm,
            borderRadius: radius.pill,
            borderColor: reaction.reactedByMe ? colors.accent : colors.border,
            backgroundColor: reaction.reactedByMe ? colors.surface3 : colors.surface1,
          },
        ]}>
        {showImage && emojiUrl ? (
          <Image
            source={{ uri: emojiUrl }}
            style={styles.reactionImage}
            onError={() => setFailedUri(emojiUrl)}
          />
        ) : (
          <Text style={{ fontSize: fontSize('body') }}>{label}</Text>
        )}
        <Text
          style={{
            color: reaction.reactedByMe ? colors.accent : colors.textMuted,
            fontSize: fontSize('caption'),
            fontWeight: '700',
          }}>
          {reaction.count}
        </Text>
      </PressableScale>
    </Animated.View>
  );
}

export type MessageListActions = Readonly<{
  canReact: boolean;
  onReact: (message: ChannelMessage, emoji: ReactionEmoji) => void;
  onActions: (message: ChannelMessage) => void;
  /** Opens the author's profile; omit to make avatars inert. */
  onAuthor?: (userId: string) => void;
  /** Presence of the authors on screen, by user id. */
  statuses?: ReadonlyMap<string, PresenceStatus>;
}>;

type RowProps = MessageListActions & {
  row: Extract<ConversationRow, { kind: 'message' }>;
  author?: ProfileSummary;
  context: RenderContext;
};

function Reactions({ row, context, canReact, onReact }: RowProps) {
  const { spacing } = useTheme();
  const reactions = (row.message.reactions ?? []).filter(item => item.count > 0);
  if (reactions.length === 0 || row.message.deletedAt) return null;
  return (
    <View style={[styles.reactions, { gap: spacing.xs, marginTop: spacing.xs }]}>
      {reactions.map(reaction => (
        <ReactionChip
          key={reactionKey(reaction.emoji)}
          reaction={reaction}
          emojiUrl={
            reaction.emoji.kind === 'custom'
              ? context.emojis.get(reaction.emoji.id)?.imageUrl
              : undefined
          }
          disabled={!canReact}
          onPress={() => onReact(row.message, reaction.emoji)}
        />
      ))}
    </View>
  );
}

/**
 * One message. A run's first row carries the avatar, author and time; the rest
 * are text only, indented to the same column, which is what keeps a busy
 * channel dense. A deleted message stays as a tombstone so later rows keep
 * their place. Long-press opens the actions sheet.
 */
/** The author's avatar on the first row of a burst; tapping it opens the profile. */
function AuthorAvatar(props: RowProps & { name: string }) {
  const { row, author, name } = props;
  const authorId = row.message.authorId;
  return (
    <View style={{ width: AVATAR }}>
      {row.head ? (
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={`Ver perfil de ${name}`}
          onPress={() => props.onAuthor?.(authorId)}>
          <Avatar
            name={name}
            uri={author?.avatarUrl}
            size={AVATAR}
            presence={props.statuses?.get(authorId.toLowerCase())}
          />
        </PressableScale>
      ) : null}
    </View>
  );
}

function MessageRow(props: RowProps) {
  const { row, author, context } = props;
  const { colors, spacing, fontSize } = useTheme();
  const reduced = useReducedMotion();
  const { message } = row;
  const name = author?.displayName ?? (message.own ? 'Vos' : 'Miembro');
  return (
    <Animated.View entering={reduced ? undefined : FadeInDown.duration(160)}>
      <PressableScale
        accessibilityRole="button"
        accessibilityHint={
          message.deletedAt ? undefined : 'Mantené presionado para ver acciones'
        }
        delayLongPress={280}
        onLongPress={message.deletedAt ? undefined : () => props.onActions(message)}
        style={[
          styles.message,
          {
            gap: spacing.sm,
            paddingHorizontal: spacing.md,
            paddingTop: row.head ? spacing.sm : 1,
            paddingBottom: 1,
          },
        ]}>
        <AuthorAvatar {...props} name={name} />
        <View style={styles.body}>
          {row.head ? (
            <Text numberOfLines={1}>
              <Text style={{ color: colors.textStrong, fontWeight: '700' }}>{name}</Text>
              <Text style={{ color: colors.textFaint, fontSize: fontSize('caption') }}>
                {`  ${timeLabel(message.createdAt)}`}
              </Text>
            </Text>
          ) : null}
          {message.deletedAt ? (
            <Text style={{ color: colors.textFaint, fontStyle: 'italic' }}>
              Mensaje eliminado
            </Text>
          ) : (
            <MessageText message={message} context={context} />
          )}
          <MessageAttachments message={message} />
          <Reactions {...props} />
        </View>
      </PressableScale>
    </Animated.View>
  );
}

export type HistoryState = Readonly<{
  hasPrevious: boolean;
  loading: boolean;
  error: string;
  onLoadPrevious: () => void;
  onRetry: () => void;
}>;

/** What sits above the oldest loaded message. */
function HistoryEdge({ history }: { history: HistoryState }) {
  const { colors, spacing } = useTheme();
  if (history.error) {
    return (
      <View style={{ gap: spacing.sm, padding: spacing.md }}>
        <Text style={{ color: colors.danger, textAlign: 'center' }}>{history.error}</Text>
        <Button variant="ghost" label="Reintentar" onPress={history.onRetry} />
      </View>
    );
  }
  if (history.loading) {
    return <ActivityIndicator color={colors.accent} style={{ padding: spacing.md }} />;
  }
  if (history.hasPrevious) return null;
  return (
    <Text style={{ color: colors.textFaint, textAlign: 'center', padding: spacing.md }}>
      Este es el comienzo del canal.
    </Text>
  );
}

type MessageListProps = MessageListActions & {
  messages: readonly ChannelMessage[];
  authors: ReadonlyMap<string, ProfileSummary>;
  context: RenderContext;
  history: HistoryState;
  /** Reports whether the newest message is on screen. */
  onAtBottomChange: (atBottom: boolean) => void;
};

/**
 * The conversation, newest at the bottom. The list is inverted so it opens on
 * the latest message and stays anchored there as new ones arrive, while
 * reaching the far end loads older history.
 */
export function MessageList(props: MessageListProps) {
  const { messages, authors, history, onAtBottomChange, ...actions } = props;
  const rows = useMemo(() => buildConversationRows(messages).reverse(), [messages]);

  function onScroll(event: NativeSyntheticEvent<NativeScrollEvent>) {
    onAtBottomChange(event.nativeEvent.contentOffset.y <= BOTTOM_SLACK);
  }

  return (
    <FlatList
      inverted
      data={rows}
      keyExtractor={row => row.key}
      keyboardShouldPersistTaps="handled"
      onScroll={onScroll}
      scrollEventThrottle={64}
      onEndReachedThreshold={0.4}
      onEndReached={() => {
        if (history.hasPrevious && !history.loading && !history.error) {
          history.onLoadPrevious();
        }
      }}
      ListFooterComponent={<HistoryEdge history={history} />}
      renderItem={({ item }) =>
        item.kind === 'day' ? (
          <DaySeparator label={item.label} />
        ) : (
          <MessageRow
            row={item}
            author={authors.get(item.message.authorId)}
            {...actions}
          />
        )
      }
    />
  );
}

const styles = StyleSheet.create({
  day: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12 },
  rule: { flex: 1, height: StyleSheet.hairlineWidth },
  message: { flexDirection: 'row', alignItems: 'flex-start' },
  body: { flex: 1 },
  reactions: { flexDirection: 'row', flexWrap: 'wrap' },
  reaction: { flexDirection: 'row', alignItems: 'center', height: 26, borderWidth: 1 },
  reactionImage: { width: 16, height: 16 },
});
