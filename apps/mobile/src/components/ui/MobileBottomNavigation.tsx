import { MotionPressable as Pressable } from './MotionPressable';
import { theme } from './theme';
import { useEffect, useState } from 'react';
import { Keyboard, StyleSheet, Text, View } from 'react-native';

export type MobileDestination = 'servers' | 'profile';

type Props = Readonly<{
  active: MobileDestination;
  navigate: (destination: MobileDestination) => void;
}>;

const destinations: readonly {
  id: MobileDestination;
  label: string;
  symbol: string;
}[] = [
  { id: 'servers', label: 'Servidores', symbol: '⌂' },
  { id: 'profile', label: 'Perfil', symbol: '●' },
];

/**
 * Present the two authenticated top-level destinations within thumb reach.
 *
 * The navigation disappears while the keyboard is open so it cannot compete
 * with a focused field or composer for the reduced viewport. Detail navigation
 * remains owned by each screen, and selecting the active destination is a
 * deliberate no-op rather than resetting that screen unexpectedly.
 */
export function MobileBottomNavigation({ active, navigate }: Props) {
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
            disabled={selected}
            onPress={() => navigate(destination.id)}
            style={({ pressed }) => [
              styles.destination,
              selected && styles.destinationSelected,
              pressed && styles.pressed,
            ]}>
            <Text style={[styles.symbol, selected && styles.textSelected]}>
              {destination.symbol}
            </Text>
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
    minHeight: 68,
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 14,
    paddingTop: 8,
    borderTopWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  destination: {
    minHeight: 52,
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
    fontSize: 13,
    fontWeight: '700',
  },
  textSelected: { color: theme.colors.text },
  pressed: { opacity: 0.78 },
});
