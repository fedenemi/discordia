import {
  useChannelAuthorNames,
  useDirectMessages,
  useNotificationHistory,
  useNotificationSession,
  useServerList,
  type NotificationHistoryItem,
} from '@discordia/shared';
import { useMemo } from 'react';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';
import Animated, { FadeInDown, useReducedMotion } from 'react-native-reanimated';

import { Icon } from '../../design/icons';
import { Button, PressableScale, Skeleton } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import {
  notificationHistoryAdapter,
  readProfileNames,
  serversAdapter,
} from '../../platform/services';
import { useForeground } from '../../platform/useForeground';
import { useWorkspaceNavigation } from '../../shell/navigation';
import { describeHistoryItem, type HistoryNames } from '../directs/directModel';
import { Notice } from '../servers/ServerPanes';

/**
 * Names for the listed items. Author names reuse the channel author reader
 * (it only needs ids), and server names come from the already loaded server
 * list; an unknown name falls back to neutral wording.
 */
function useHistoryNames(items: readonly NotificationHistoryItem[]): HistoryNames {
  const servers = useServerList(serversAdapter);
  const authors = useMemo(
    () =>
      items.flatMap(item =>
        item.kind === 'direct'
          ? [
              {
                id: item.id,
                serverId: '',
                channelId: '',
                authorId: item.authorId,
                clientMessageId: item.id,
                sequence: 0,
                content: null,
                createdAt: item.createdAt,
                own: false,
              },
            ]
          : [],
      ),
    [items],
  );
  const users = useChannelAuthorNames(
    'notifications',
    'history',
    authors,
    readProfileNames,
  );
  const serverNames = useMemo(
    () => new Map(servers.data.map(server => [server.id, server.name])),
    [servers.data],
  );
  return { users, servers: serverNames };
}

type RowProps = {
  item: NotificationHistoryItem;
  index: number;
  names: HistoryNames;
  onOpen: () => void;
};

function HistoryRow({ item, index, names, onOpen }: RowProps) {
  const { colors, layout, radius, spacing, fontSize } = useTheme();
  const reduced = useReducedMotion();
  const shown = describeHistoryItem(item, names);
  return (
    <Animated.View
      entering={
        reduced ? undefined : FadeInDown.delay(Math.min(index, 8) * 25).duration(180)
      }>
      <PressableScale
        accessibilityRole="button"
        onPress={onOpen}
        style={[
          styles.row,
          {
            minHeight: layout.nativeRowHeight + spacing.sm,
            gap: spacing.md,
            paddingHorizontal: spacing.md,
            borderRadius: radius.md,
            backgroundColor: colors.surface1,
          },
        ]}>
        <Icon name={shown.icon} size={20} color={colors.accent} />
        <View style={{ flex: 1 }}>
          <Text numberOfLines={1} style={{ color: colors.textStrong, fontWeight: '600' }}>
            {shown.title}
          </Text>
          <Text style={{ color: colors.textFaint, fontSize: fontSize('caption') }}>
            {shown.detail}
          </Text>
        </View>
      </PressableScale>
    </Animated.View>
  );
}

function Header() {
  const { colors, spacing, fontSize } = useTheme();
  const session = useNotificationSession();
  return (
    <View style={{ gap: spacing.sm, padding: spacing.sm }}>
      <View style={[styles.row, { gap: spacing.md }]}>
        <Text
          accessibilityRole="header"
          style={{
            flex: 1,
            color: colors.textStrong,
            fontSize: fontSize('title'),
            fontWeight: '800',
          }}>
          Notificaciones
        </Text>
        <Button
          variant="ghost"
          label="Marcar todo como leído"
          busy={session.markingAll}
          onPress={() => void session.markAll()}
        />
      </View>
      <Text style={{ color: colors.textFaint, fontSize: fontSize('caption') }}>
        Menciones y mensajes directos de los últimos 30 días.
      </Text>
      {session.markAllError ? (
        <Text style={{ color: colors.danger }}>{session.markAllError}</Text>
      ) : null}
    </View>
  );
}

type History = ReturnType<typeof useNotificationHistory>;

function Empty({ history }: { history: History }) {
  if (history.loading) return <Skeleton height={40} />;
  if (history.error) {
    return (
      <Notice
        text="No pudimos cargar tus notificaciones."
        action="Reintentar"
        onAction={history.refresh}
      />
    );
  }
  return <Notice text="No tenés notificaciones recientes." />;
}

/**
 * The notification centre: recent mentions and direct messages, newest first.
 * Opening an item hands off to the feature that owns it, which authorises the
 * view again, so a stale entry for a channel the user left opens nothing.
 */
export function NotificationsTab() {
  const { colors, spacing } = useTheme();
  const foreground = useForeground();
  const history = useNotificationHistory(notificationHistoryAdapter, foreground);
  const names = useHistoryNames(history.items);
  const navigation = useWorkspaceNavigation();
  const dm = useDirectMessages();

  function open(item: NotificationHistoryItem) {
    if (item.kind === 'mention') {
      navigation.openChannel(item.serverId, item.channelId);
      return;
    }
    const known = dm.conversations.find(entry => entry.id === item.conversationId);
    navigation.openDirect(
      known?.recipient ?? {
        userId: item.authorId,
        name: names.users.get(item.authorId) ?? 'Mensaje directo',
      },
    );
  }

  return (
    <FlatList
      data={history.items}
      keyExtractor={item => `${item.kind}:${item.id}`}
      contentContainerStyle={{ gap: spacing.xs, padding: spacing.sm, flexGrow: 1 }}
      refreshControl={
        <RefreshControl
          refreshing={history.loading && history.items.length > 0}
          onRefresh={history.refresh}
          tintColor={colors.accent}
        />
      }
      onEndReachedThreshold={0.4}
      onEndReached={() => {
        if (history.hasMore && !history.loading) history.loadMore();
      }}
      ListHeaderComponent={<Header />}
      ListEmptyComponent={<Empty history={history} />}
      renderItem={({ item, index }) => (
        <HistoryRow item={item} index={index} names={names} onOpen={() => open(item)} />
      )}
    />
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
});
