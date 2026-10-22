import type { ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Icon, IconButton } from './Icon';
import { theme } from './theme';

type Props = {
  action?: ReactNode;
  name: string;
  topic?: string;
  server?: string;
  voice?: boolean;
  status?: string;
  connected?: boolean;
  back: () => void;
};

export function ChannelHeader({
  action,
  name,
  topic,
  server,
  voice = false,
  status,
  connected,
  back,
}: Props) {
  return (
    <View style={s.header} accessibilityLabel={`Canal ${voice ? '' : '#'}${name}`}>
      <IconButton
        icon="back"
        label={server ? `Volver a ${server}` : 'Volver al servidor'}
        onPress={back}
      />
      <Icon name={voice ? 'headphones' : 'channels'} />
      <View style={s.identity}>
        <Text accessibilityRole="header" numberOfLines={1} style={s.title}>
          {name}
        </Text>
        {server && (
          <Text numberOfLines={1} style={s.server}>
            {server}
          </Text>
        )}
        {topic && (
          <ScrollView accessibilityLabel="Tema del canal" style={s.topicRegion}>
            <Text style={s.topic}>{topic}</Text>
          </ScrollView>
        )}
      </View>
      {action}
      {status && (
        <Text
          accessibilityLiveRegion="polite"
          style={[s.status, connected && s.connected]}>
          {status}
        </Text>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  header: {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingRight: 12,
    borderBottomWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  identity: { flex: 1, minWidth: 0, gap: 2, paddingVertical: 8 },
  title: { color: theme.colors.text, fontSize: 16, fontWeight: '700' },
  server: { color: theme.colors.muted, fontSize: 11 },
  topicRegion: { maxHeight: 96, flexGrow: 0 },
  topic: { color: theme.colors.muted, fontSize: 12, flexShrink: 1 },
  status: {
    color: theme.colors.muted,
    fontSize: 10,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 20,
    paddingHorizontal: 7,
    paddingVertical: 4,
  },
  connected: {
    color: theme.colors.success,
    backgroundColor: '#182A25',
    borderColor: '#315046',
  },
});
