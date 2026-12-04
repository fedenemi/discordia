import {
  useDirectMessages,
  usePresence,
  type DirectConversation as Summary,
  type DirectMessagesViewModel,
  type PresenceStatus,
} from '@discordia/shared';
import { FlatList, StyleSheet, View } from 'react-native';
import Animated, {
  FadeInDown,
  LinearTransition,
  useReducedMotion,
} from 'react-native-reanimated';

import { Avatar, PressableScale, Skeleton } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { Notice } from '../servers/ServerPanes';
import { DirectConversation } from './DirectConversation';

type RowProps = {
  conversation: Summary;
  index: number;
  presence?: PresenceStatus;
  onOpen: () => void;
};

function ConversationRow({ conversation, index, presence, onOpen }: RowProps) {
  const { colors, layout, radius, spacing, fontSize } = useTheme();
  const reduced = useReducedMotion();
  const { recipient } = conversation;
  return (
    <Animated.View
      entering={
        reduced ? undefined : FadeInDown.delay(Math.min(index, 8) * 30).springify()
      }
      layout={LinearTransition.springify().damping(28)}>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={`Conversación con ${recipient.name}`}
        onPress={onOpen}
        style={[
          styles.row,
          {
            minHeight: layout.nativeRowHeight + spacing.sm,
            gap: spacing.md,
            paddingHorizontal: spacing.md,
            borderRadius: radius.md,
          },
        ]}>
        <Avatar
          name={recipient.name}
          uri={recipient.avatarUrl}
          size={36}
          presence={presence ?? 'unavailable'}
        />
        <Text
          numberOfLines={1}
          style={{
            flex: 1,
            color: colors.textStrong,
            fontSize: fontSize('body'),
            fontWeight: '600',
          }}>
          {recipient.name}
        </Text>
      </PressableScale>
    </Animated.View>
  );
}

function ListSkeleton() {
  const { spacing } = useTheme();
  return (
    <View style={{ gap: spacing.md, padding: spacing.md }}>
      {[0, 1, 2, 3].map(key => (
        <Skeleton key={key} height={36} />
      ))}
    </View>
  );
}

/**
 * Conversations in the order the session supplies (most recent activity
 * first). Presence is observed for the listed recipients only.
 */
function ConversationList({ dm }: { dm: DirectMessagesViewModel }) {
  const { colors, spacing, fontSize } = useTheme();
  const presence = usePresence(dm.conversations.map(item => item.recipient.userId));
  if (dm.loadingConversations && dm.conversations.length === 0) return <ListSkeleton />;
  return (
    <FlatList
      data={dm.conversations}
      keyExtractor={item => item.id}
      contentContainerStyle={{ padding: spacing.sm, gap: 2, flexGrow: 1 }}
      onEndReachedThreshold={0.4}
      onEndReached={() => {
        if (dm.hasMoreConversations) dm.loadMoreConversations();
      }}
      ListHeaderComponent={
        <Text
          accessibilityRole="header"
          style={{
            color: colors.textStrong,
            fontSize: fontSize('title'),
            fontWeight: '800',
            padding: spacing.sm,
          }}>
          Mensajes directos
        </Text>
      }
      ListEmptyComponent={
        dm.error ? (
          <Notice text={dm.error} action="Reintentar" onAction={dm.retry} />
        ) : (
          <Notice text="Todavía no tenés conversaciones. Abrí el perfil de alguien para escribirle." />
        )
      }
      renderItem={({ item, index }) => (
        <ConversationRow
          conversation={item}
          index={index}
          presence={presence.statuses.get(item.recipient.userId.toLowerCase())}
          onOpen={() => dm.select(item.recipient)}
        />
      )}
    />
  );
}

/**
 * The "Mensajes" tab. The shared session owns the socket, the conversation
 * list, history and drafts for the whole login, so leaving this tab and coming
 * back shows the same conversation with its draft intact.
 */
export function DirectsTab() {
  const dm = useDirectMessages();
  return (
    <View style={styles.fill}>
      {dm.selected ? (
        <DirectConversation key={dm.selected.userId} dm={dm} recipient={dm.selected} />
      ) : (
        <ConversationList dm={dm} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center' },
});
