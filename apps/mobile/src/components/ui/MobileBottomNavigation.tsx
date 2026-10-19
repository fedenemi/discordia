import { MotionPressable as Pressable } from './MotionPressable';
import { Icon, type IconName } from './Icon';
import { theme } from './theme';
import { useEffect, useState } from 'react';
import { Keyboard, StyleSheet, Text, View } from 'react-native';

export type MobileDestination = 'servers' | 'profile';

type Props = Readonly<{
  active: MobileDestination;
  navigate: (destination: MobileDestination) => void;
  allowActivePress?: boolean;
}>;

const destinations: readonly {
  id: MobileDestination;
  label: string;
  icon: IconName;
}[] = [
  { id: 'servers', label: 'Servidores', icon: 'channels' },
  { id: 'profile', label: 'Perfil', icon: 'user' },
];

/**
 * Present the two authenticated top-level destinations within thumb reach.
 *
 * The navigation disappears while the keyboard is open so it cannot compete
 * with a focused field or composer for the reduced viewport. Detail navigation
 * remains owned by each screen. A workspace may reopen its server drawer from
 * the active tab; Profile keeps that tab a no-op instead of resetting its draft.
 */
export function MobileBottomNavigation({
  active,
  navigate,
  allowActivePress = false,
}: Props) {
  const [keyboardVisible, setKeyboardVisible] = useState(false);

  useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', () => setKeyboardVisible(true));
    const hidden = Keyboard.addListener('keyboardDidHide', () =>
      setKeyboardVisible(false),
    );
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);

  if (keyboardVisible) return null;

  return (
    <View accessibilityRole="tablist" style={styles.navigation}>
      {destinations.map(destination => {
        const selected = destination.id === active;
        return (
          <Pressable
            key={destination.id}
            accessibilityRole="tab"
            accessibilityLabel={destination.label}
            accessibilityState={{ selected }}
            disabled={selected && !allowActivePress}
            onPress={() => navigate(destination.id)}
            style={({ pressed }) => [
              styles.destination,
              selected && styles.destinationSelected,
              pressed && styles.pressed,
            ]}>
            <Icon
              name={destination.icon}
              size={20}
              color={selected ? theme.colors.brand : theme.colors.muted}
            />
            <Text style={[styles.label, selected && styles.textSelected]}>
              {destination.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  navigation: {
    minHeight: 64,
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 14,
    paddingTop: 8,
    borderTopWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  destination: {
    minHeight: 48,
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    borderRadius: 12,
  },
  destinationSelected: {
    backgroundColor: theme.colors.brandSoft,
  },
  symbol: {
    color: theme.colors.muted,
    fontSize: 19,
    fontWeight: '800',
  },
  label: {
    color: theme.colors.muted,
    fontSize: 12,
    fontWeight: '700',
  },
  textSelected: { color: theme.colors.text },
  pressed: { opacity: 0.78 },
});
