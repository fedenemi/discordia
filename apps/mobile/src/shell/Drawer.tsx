import type { ReactNode } from 'react';
import { FlatList, SectionList, StyleSheet, View } from 'react-native';
import Animated, { FadeInDown, LinearTransition } from 'react-native-reanimated';

import { Icon } from '../design/icons';
import { Avatar, Badge, PressableScale } from '../design/primitives';
import { Text } from '../design/text';
import { useTheme } from '../design/theme';

export type RailServer = {
  id: string;
  name: string;
  iconUrl?: string | null;
  unread?: boolean;
  mentions?: number;
};

export type ListChannel = {
  id: string;
  name: string;
  kind: 'text' | 'voice';
  unread?: boolean;
  mentioned?: boolean;
  muted?: boolean;
  /** People currently in a voice channel, shown under its row. */
  occupants?: readonly ChannelOccupant[];
};

export type ChannelOccupant = {
  id: string;
  name: string;
  avatarUrl?: string | null;
  muted?: boolean;
};

export type ListGroup = {
  /** `null` is the server's uncategorised "General" group. */
  id: string | null;
  name: string;
  channels: readonly ListChannel[];
};

type RailProps = {
  servers: readonly RailServer[];
  selected?: string;
  onSelect: (id: string) => void;
  /** Long press opens the server's action sheet. */
  onActions: (id: string) => void;
  /** Opens "create or join a server". */
  onAdd: () => void;
  onEndReached?: () => void;
};

type RailEntryProps = {
  server: RailServer;
  selected: boolean;
  onPress: () => void;
  onLongPress?: () => void;
  children?: ReactNode;
};

function RailEntry({ server, selected, onPress, onLongPress, children }: RailEntryProps) {
  const { colors, radius } = useTheme();
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={server.name}
      accessibilityHint={onLongPress ? 'Mantené presionado para ver acciones' : undefined}
      accessibilityState={{ selected }}
      onPress={onPress}
      onLongPress={onLongPress}
      style={styles.railEntry}>
      <View
        style={[
          styles.pill,
          {
            height: selected ? 28 : server.unread ? 8 : 0,
            backgroundColor: selected ? colors.accentMid : colors.textStrong,
            borderRadius: radius.pill,
          },
        ]}
      />
      {children ?? <Avatar name={server.name} uri={server.iconUrl} size={44} />}
      <View style={styles.railBadge}>
        <Badge count={server.mentions ?? 0} />
      </View>
    </PressableScale>
  );
}

function AddGlyph() {
  const { colors } = useTheme();
  return (
    <View style={[styles.add, { backgroundColor: colors.surface2 }]}>
      <Icon name="plus" size={22} color={colors.success} />
    </View>
  );
}

/** Vertical server list on the edge of the left drawer, ending in "add". */
export function ServerRail(props: RailProps) {
  const { colors, layout, spacing } = useTheme();
  const { servers, selected, onSelect, onActions, onAdd } = props;
  return (
    <FlatList
      style={{
        flexGrow: 0,
        width: layout.railWidth + spacing.sm,
        backgroundColor: colors.surface0,
      }}
      contentContainerStyle={{ gap: spacing.sm, paddingVertical: spacing.sm }}
      data={servers}
      keyExtractor={server => server.id}
      onEndReached={props.onEndReached}
      renderItem={({ item }) => (
        <RailEntry
          server={item}
          selected={selected === item.id}
          onPress={() => onSelect(item.id)}
          onLongPress={() => onActions(item.id)}
        />
      )}
      ListFooterComponent={
        <RailEntry
          server={{ id: 'add', name: 'Crear o unirte a un servidor' }}
          selected={false}
          onPress={onAdd}>
          <AddGlyph />
        </RailEntry>
      }
    />
  );
}

type RowHandlers = {
  selected?: string;
  onSelect: (channelId: string) => void;
  onActions: (channelId: string) => void;
};

function ChannelRow({ channel, ...handlers }: { channel: ListChannel } & RowHandlers) {
  const { colors, layout, radius, spacing, fontSize } = useTheme();
  const selected = handlers.selected === channel.id;
  const strong = selected || channel.unread || channel.mentioned;
  return (
    <Animated.View
      entering={FadeInDown.springify()}
      layout={LinearTransition.springify().damping(30)}>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={`${channel.kind === 'voice' ? 'Canal de voz' : 'Canal'} ${channel.name}`}
        accessibilityHint="Mantené presionado para ver acciones"
        accessibilityState={{ selected }}
        onPress={() => handlers.onSelect(channel.id)}
        onLongPress={() => handlers.onActions(channel.id)}
        style={[
          styles.channelRow,
          {
            height: layout.nativeRowHeight,
            borderRadius: radius.md,
            paddingHorizontal: spacing.md,
            gap: spacing.sm,
            backgroundColor: selected ? colors.surface3 : 'transparent',
            opacity: channel.muted && !selected ? 0.55 : 1,
          },
        ]}>
        <Icon
          name={channel.kind === 'voice' ? 'volume' : 'hash'}
          size={18}
          color={colors.textFaint}
        />
        <Text
          numberOfLines={1}
          style={{
            flex: 1,
            color: strong ? colors.textStrong : colors.textMuted,
            fontSize: fontSize('body'),
            fontWeight: strong ? '700' : '500',
          }}>
          {channel.name}
        </Text>
        {channel.muted ? (
          <Icon name="bellOff" size={14} color={colors.textFaint} />
        ) : null}
        <Badge count={channel.mentioned ? 1 : 0} glyph="@" />
      </PressableScale>
    </Animated.View>
  );
}

/** Small rows under a voice channel naming who is inside. */
function Occupants({ people }: { people: readonly ChannelOccupant[] }) {
  const { colors, spacing, fontSize } = useTheme();
  return (
    <View style={{ paddingLeft: spacing.xl, paddingBottom: spacing.xs, gap: 2 }}>
      {people.map(person => (
        <View key={person.id} style={[styles.channelRow, { gap: spacing.sm }]}>
          <Avatar name={person.name} uri={person.avatarUrl} size={20} />
          <Text
            numberOfLines={1}
            style={{ flex: 1, color: colors.textMuted, fontSize: fontSize('caption') }}>
            {person.name}
          </Text>
          {person.muted ? (
            <Icon name="micOff" size={12} color={colors.textFaint} />
          ) : null}
        </View>
      ))}
    </View>
  );
}

type ChannelListProps = RowHandlers & {
  groups: readonly ListGroup[];
  /** Adds a channel to a group; hidden when omitted. */
  onAddChannel?: (groupId: string | null) => void;
};

/** Compact channel rows grouped under their category headers. */
export function ChannelList({ groups, onAddChannel, ...handlers }: ChannelListProps) {
  const { colors, spacing, fontSize } = useTheme();
  return (
    <SectionList
      sections={groups.map(group => ({ ...group, data: group.channels }))}
      keyExtractor={channel => channel.id}
      stickySectionHeadersEnabled={false}
      contentContainerStyle={{ paddingHorizontal: spacing.sm, paddingBottom: spacing.lg }}
      renderSectionHeader={({ section }) => (
        <View style={[styles.groupHeader, { paddingHorizontal: spacing.sm }]}>
          <Text
            accessibilityRole="header"
            numberOfLines={1}
            style={{
              flex: 1,
              color: colors.textFaint,
              fontSize: fontSize('caption'),
              fontWeight: '800',
              textTransform: 'uppercase',
            }}>
            {section.name}
          </Text>
          {onAddChannel ? (
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={`Crear canal en ${section.name}`}
              hitSlop={10}
              onPress={() => onAddChannel(section.id)}>
              <Text style={{ color: colors.textMuted, fontSize: fontSize('title') }}>
                +
              </Text>
            </PressableScale>
          ) : null}
        </View>
      )}
      renderItem={({ item }) => (
        <>
          <ChannelRow channel={item} {...handlers} />
          {item.occupants?.length ? <Occupants people={item.occupants} /> : null}
        </>
      )}
    />
  );
}

const styles = StyleSheet.create({
  railEntry: { alignItems: 'center', justifyContent: 'center' },
  pill: { position: 'absolute', left: 0, width: 3 },
  railBadge: { position: 'absolute', right: 4, bottom: -2 },
  add: {
    width: 44,
    height: 44,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  channelRow: { flexDirection: 'row', alignItems: 'center' },
  groupHeader: { flexDirection: 'row', alignItems: 'center', height: 32 },
});
