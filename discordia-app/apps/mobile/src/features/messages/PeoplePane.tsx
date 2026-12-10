import {
  groupChannelPeople,
  usePresence,
  type ChannelPeople,
  type ChannelPeopleGroup,
  type ChannelPerson,
  type PresenceStatus,
} from '@discordia/shared';
import { ActivityIndicator, SectionList, StyleSheet, View } from 'react-native';
import Animated, { FadeInDown, useReducedMotion } from 'react-native-reanimated';

import { Avatar, LinkText, PressableScale, Skeleton } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { useWorkspaceNavigation } from '../../shell/navigation';

/** Presence is observed for a window of people, not for an unbounded list. */
const PRESENCE_WINDOW = 100;
const ROW_HEIGHT = 40;

type RowProps = { person: ChannelPerson; status: PresenceStatus | undefined };

function Row({ person, status }: RowProps) {
  const { colors, spacing, radius, fontSize } = useTheme();
  const reduced = useReducedMotion();
  const { openProfile } = useWorkspaceNavigation();
  return (
    <Animated.View entering={reduced ? undefined : FadeInDown.duration(160)}>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={person.name}
        accessibilityHint="Abre el perfil"
        onPress={() => openProfile(person.userId)}
        style={[
          styles.row,
          { gap: spacing.sm, paddingHorizontal: spacing.sm, borderRadius: radius.md },
        ]}>
        <Avatar name={person.name} uri={person.avatarUrl} size={28} presence={status} />
        <Text
          numberOfLines={1}
          style={{ flex: 1, color: colors.text, fontSize: fontSize('body') }}>
          {person.name}
        </Text>
      </PressableScale>
    </Animated.View>
  );
}

function Loading() {
  const { spacing } = useTheme();
  return (
    <View style={{ gap: spacing.md }} accessibilityElementsHidden>
      <Skeleton width="60%" />
      <Skeleton />
      <Skeleton width="80%" />
    </View>
  );
}

type Section = Omit<ChannelPeopleGroup, 'people'> & { data: readonly ChannelPerson[] };

function PeopleList({ model }: { model: ChannelPeople }) {
  const { colors, spacing, fontSize } = useTheme();
  const ids = model.people.slice(0, PRESENCE_WINDOW).map(person => person.userId);
  const { statuses } = usePresence(ids);
  const groups = groupChannelPeople(model.people, statuses);
  // With no presence at all the single "unknown" group needs no heading.
  const headings = groups.some(group => group.key !== 'unknown');
  const sections: Section[] = groups.map(({ people, ...group }) => ({
    ...group,
    data: people,
  }));
  return (
    <SectionList
      sections={sections}
      keyExtractor={person => person.userId}
      stickySectionHeadersEnabled={false}
      onEndReachedThreshold={0.4}
      onEndReached={() => void model.loadMore()}
      renderSectionHeader={({ section }) =>
        headings ? (
          <Text
            accessibilityRole="header"
            style={{
              color: colors.textFaint,
              fontSize: fontSize('caption'),
              paddingVertical: spacing.xs,
              paddingHorizontal: spacing.sm,
            }}>
            {`${section.title.toLocaleUpperCase('es-AR')} — ${section.data.length}`}
          </Text>
        ) : null
      }
      renderItem={({ item }) => (
        <Row person={item} status={statuses.get(item.userId.toLowerCase())} />
      )}
      ListFooterComponent={
        model.loadingMore ? <ActivityIndicator color={colors.accent} /> : null
      }
    />
  );
}

function Body({ model }: { model: ChannelPeople }) {
  const { colors } = useTheme();
  if (model.status === 'loading') return <Loading />;
  if (model.status === 'error') {
    return (
      <View accessibilityRole="alert">
        <Text style={{ color: colors.textMuted }}>
          No pudimos cargar las personas del canal.
        </Text>
        <LinkText label="Reintentar" onPress={model.retry} />
      </View>
    );
  }
  if (model.people.length === 0) {
    return <Text style={{ color: colors.textMuted }}>No hay personas para mostrar.</Text>;
  }
  return <PeopleList model={model} />;
}

/**
 * Who can see the selected channel. The list comes from the mention selector,
 * the only people listing an ordinary member may read, so it is not presented
 * as a server roster: there are no roles and no moderation actions, and the
 * caption says what the list is. Reaching the end loads the next page; tapping
 * a person opens the same profile sheet as a message author.
 */
export function PeoplePane({ model }: { model: ChannelPeople }) {
  const { colors, spacing, fontSize } = useTheme();
  return (
    <View style={{ flex: 1, gap: spacing.sm }}>
      <Text style={{ color: colors.textMuted, fontSize: fontSize('caption') }}>
        Quienes pueden ver este canal.
      </Text>
      <Body model={model} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', height: ROW_HEIGHT },
});
