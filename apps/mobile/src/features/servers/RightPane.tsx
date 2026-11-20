import {
  useChannelPeople,
  type ServerChannel,
  type ServerDetail,
} from '@discordia/shared';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Icon, type IconName } from '../../design/icons';
import { PressableScale } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { readMentionOptions, readProfileSummaries } from '../../platform/services';
import { PeoplePane } from '../messages/PeoplePane';
import { SearchPane } from '../messages/SearchPane';

type Tab = 'people' | 'search';

type TabButtonProps = {
  label: string;
  icon: IconName;
  selected: boolean;
  onPress: () => void;
};

function TabButton({ label, icon, selected, onPress }: TabButtonProps) {
  const { colors, spacing, radius, fontSize } = useTheme();
  const tint = selected ? colors.text : colors.textMuted;
  return (
    <PressableScale
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[
        styles.tab,
        {
          gap: spacing.xs,
          borderRadius: radius.md,
          backgroundColor: selected ? colors.surface3 : 'transparent',
        },
      ]}>
      <Icon name={icon} size={18} color={tint} />
      <Text style={{ color: tint, fontSize: fontSize('body') }}>{label}</Text>
    </PressableScale>
  );
}

type RightPaneProps = {
  detail: ServerDetail;
  /** The selected channel; people are listed only for a text channel. */
  channel: ServerChannel | undefined;
  onOpenChannel: (channelId: string) => void;
};

/**
 * The right pane of the servers tab: the people of the selected channel and
 * the server's message search. The people tab exists only while the list can
 * be read (a text channel the member may write in); otherwise the pane is the
 * search alone, as before.
 */
export function RightPane({ detail, channel, onOpenChannel }: RightPaneProps) {
  const { colors, spacing } = useTheme();
  const [tab, setTab] = useState<Tab>('people');
  const text = channel?.kind === 'text' ? channel : undefined;
  const people = useChannelPeople(
    detail.id,
    text?.id ?? '',
    readMentionOptions,
    readProfileSummaries,
    Boolean(text),
  );
  if (people.status === 'unavailable') {
    return <SearchPane detail={detail} onOpenChannel={onOpenChannel} />;
  }
  return (
    <View style={[styles.fill, { backgroundColor: colors.surface1 }]}>
      <View
        accessibilityRole="tablist"
        style={[styles.tabs, { gap: spacing.xs, padding: spacing.sm }]}>
        <TabButton
          label="Personas"
          icon="users"
          selected={tab === 'people'}
          onPress={() => setTab('people')}
        />
        <TabButton
          label="Buscar"
          icon="search"
          selected={tab === 'search'}
          onPress={() => setTab('search')}
        />
      </View>
      {tab === 'people' ? (
        <View style={[styles.fill, { paddingHorizontal: spacing.md }]}>
          <PeoplePane model={people} />
        </View>
      ) : (
        <SearchPane detail={detail} onOpenChannel={onOpenChannel} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  tabs: { flexDirection: 'row' },
  tab: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    height: 40,
  },
});
