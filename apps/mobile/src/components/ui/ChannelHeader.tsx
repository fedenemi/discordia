import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Icon, IconButton } from './Icon';
import { theme } from './theme';

export function ChannelHeader({
  action,
  name,
  server,
  voice = false,
  status,
  connected,
  back,
}: {
  action?: ReactNode;
  name: string;
  server?: string;
  voice?: boolean;
  status?: string;
  connected?: boolean;
  back: () => void;
}) {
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
