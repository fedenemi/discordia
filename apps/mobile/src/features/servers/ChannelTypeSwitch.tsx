import { useMemo } from 'react';
import { PanResponder, StyleSheet, Text, View } from 'react-native';
import type { ChannelKind } from '@discordia/shared';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { theme } from '../../components/ui/theme';

export function ChannelTypeSwitch({
  value,
  onChange,
  disabled,
}: {
  value: ChannelKind;
  onChange: (kind: ChannelKind) => void;
  disabled: boolean;
}) {
  const swipe = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, gesture) =>
          !disabled &&
          Math.abs(gesture.dx) > 12 &&
          Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.5,
        onPanResponderRelease: (_, gesture) => {
          if (!disabled && Math.abs(gesture.dx) > 20)
            onChange(gesture.dx > 0 ? 'voice' : 'text');
        },
      }),
    [disabled, onChange],
  );
  return (
    <View style={styles.track} {...swipe.panHandlers}>
      {(['text', 'voice'] as const).map(kind => (
        <Pressable
          key={kind}
          accessibilityRole="radio"
          accessibilityLabel={kind === 'text' ? 'Canal de texto' : 'Canal de voz'}
          accessibilityState={{ checked: value === kind, disabled }}
          disabled={disabled}
          onPress={() => onChange(kind)}
          style={[styles.option, value === kind && styles.selected]}>
          <Text style={[styles.label, value === kind && styles.active]}>
            {kind === 'text' ? '# Texto' : '◖◗ Voz'}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: 16,
    backgroundColor: theme.colors.background,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  option: {
    flex: 1,
    minHeight: 48,
    paddingHorizontal: 8,
    paddingVertical: 8,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
  },
  selected: {
    backgroundColor: theme.colors.brandSoft,
    borderWidth: 1,
    borderColor: theme.colors.brand,
  },
  label: { color: theme.colors.muted, fontSize: 14, fontWeight: '600' },
  active: { color: '#E1DEFF' },
});
