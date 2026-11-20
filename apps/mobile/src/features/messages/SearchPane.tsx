import {
  useChannelAuthorSummaries,
  useServerMessageSearch,
  type ChannelMessage,
  type MessageSearchItem,
  type ServerDetail,
} from '@discordia/shared';
import { useMemo } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';

import { Button, Field, LinkText, PressableScale } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { readProfileSummaries, searchMessages } from '../../platform/services';
import { gatewaySession } from '../../platform/session';
import { timeLabel } from './messageModel';

type Search = ReturnType<typeof useServerMessageSearch>;

const stamp = new Intl.DateTimeFormat('es-AR', { day: 'numeric', month: 'short' });

/** Search hits shaped like messages so the shared author reader can name them. */
function asMessages(items: readonly MessageSearchItem[]): ChannelMessage[] {
  return items.map(item => ({ ...item, clientMessageId: item.id, own: false }));
}

type ResultProps = {
  item: MessageSearchItem;
  author: string;
  channel: string;
  onOpen: () => void;
  onFilterAuthor: () => void;
};

function Result({ item, author, channel, onOpen, onFilterAuthor }: ResultProps) {
  const { colors, radius, spacing, fontSize } = useTheme();
  return (
    <Animated.View entering={FadeInDown.duration(140)}>
      <PressableScale
        accessibilityRole="button"
        accessibilityHint="Abre el canal de este mensaje"
        onPress={onOpen}
        onLongPress={onFilterAuthor}
        style={{
          gap: 2,
          padding: spacing.sm,
          borderRadius: radius.md,
          backgroundColor: colors.surface2,
        }}>
        <Text numberOfLines={1} style={{ fontSize: fontSize('caption') }}>
          <Text style={{ color: colors.textStrong, fontWeight: '700' }}>{author}</Text>
          <Text style={{ color: colors.textFaint }}>
            {`  #${channel} · ${stamp.format(new Date(item.createdAt))} ${timeLabel(item.createdAt)}`}
          </Text>
        </Text>
        <Text numberOfLines={3} style={{ color: colors.text }}>
          {item.content || 'Adjunto'}
        </Text>
      </PressableScale>
    </Animated.View>
  );
}

/** Failure, loading and "nothing found" states under the form. */
function SearchState({ search }: { search: Search }) {
  const { colors, spacing } = useTheme();
  if (search.error) {
    const expired = search.error.code === 'session_expired' && search.canRecover;
    return (
      <View style={{ gap: spacing.sm }}>
        <Text accessibilityLiveRegion="polite" style={{ color: colors.danger }}>
          {search.error.message}
        </Text>
        <Button
          variant="ghost"
          label={expired ? 'Recuperar sesión' : 'Reintentar'}
          busy={search.recovering}
          onPress={() => void (expired ? search.recover() : search.retry())}
        />
      </View>
    );
  }
  if (search.loading) return <ActivityIndicator color={colors.accent} />;
  if (search.loaded && search.items.length === 0) {
    return <Text style={{ color: colors.textFaint }}>No encontramos mensajes.</Text>;
  }
  return null;
}

type Naming = { search: Search; authorName: (id: string) => string };

function SearchForm({ search, authorName }: Naming) {
  const { colors, spacing } = useTheme();
  return (
    <>
      <Field
        label="Buscar en el servidor"
        value={search.text}
        onChangeText={search.setText}
        returnKeyType="search"
        maxLength={200}
        onSubmitEditing={() => void search.search()}
      />
      {search.authorId ? (
        <View style={[styles.row, { gap: spacing.sm }]}>
          <Text numberOfLines={1} style={{ flex: 1, color: colors.textMuted }}>
            Solo mensajes de {authorName(search.authorId)}
          </Text>
          <LinkText label="Quitar" onPress={() => search.setAuthorId('')} />
        </View>
      ) : null}
      <Button label="Buscar" busy={search.loading} onPress={() => void search.search()} />
    </>
  );
}

type ResultsProps = Naming & {
  channelName: (id: string) => string;
  onOpenChannel: (channelId: string) => void;
};

function Results({ search, authorName, channelName, onOpenChannel }: ResultsProps) {
  const { colors, spacing } = useTheme();
  return (
    <FlatList
      data={search.items}
      keyExtractor={item => item.id}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ gap: spacing.xs }}
      onEndReachedThreshold={0.4}
      onEndReached={() => void search.loadMore()}
      ListFooterComponent={
        search.loadingMore ? <ActivityIndicator color={colors.accent} /> : null
      }
      renderItem={({ item }) => (
        <Result
          item={item}
          author={authorName(item.authorId)}
          channel={channelName(item.channelId)}
          onOpen={() => onOpenChannel(item.channelId)}
          onFilterAuthor={() => search.setAuthorId(item.authorId)}
        />
      )}
    />
  );
}

type SearchPaneProps = {
  detail: ServerDetail;
  onOpenChannel: (channelId: string) => void;
};

/**
 * Search across the channels of a server the member can read. The visibility
 * key changes when the set of readable channels changes, which makes the shared
 * hook drop results the member may no longer be allowed to see. Long-pressing a
 * result narrows the search to its author.
 */
export function SearchPane({ detail, onOpenChannel }: SearchPaneProps) {
  const { colors, spacing } = useTheme();
  const channels = useMemo(
    () => new Map(detail.channels.map(channel => [channel.id, channel.name])),
    [detail.channels],
  );
  const visibility = [...channels.keys()].sort().join(',');
  const search = useServerMessageSearch(
    detail.id,
    searchMessages,
    visibility,
    gatewaySession.refresh,
  );
  const hits = useMemo(() => asMessages(search.items), [search.items]);
  const authors = useChannelAuthorSummaries(
    detail.id,
    'search',
    hits,
    readProfileSummaries,
  );
  const nameOf = (id: string) => authors.get(id)?.displayName ?? 'Miembro';
  return (
    <View
      style={{
        flex: 1,
        gap: spacing.sm,
        padding: spacing.md,
        backgroundColor: colors.surface1,
      }}>
      <SearchForm search={search} authorName={nameOf} />
      <SearchState search={search} />
      <Results
        search={search}
        authorName={nameOf}
        channelName={id => channels.get(id) ?? 'canal'}
        onOpenChannel={onOpenChannel}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
});
