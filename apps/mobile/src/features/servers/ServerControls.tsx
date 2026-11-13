import type { ComponentPropsWithRef } from 'react';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { ActivityIndicator, Text, View } from 'react-native';
import { styles } from './styles';

export function ServerButton({
  title,
  onPress,
  disabled = false,
  primary = false,
  destructive = false,
  selected,
  expanded,
  accessibilityLabel,
  focusRef,
}: {
  focusRef?: ComponentPropsWithRef<typeof Pressable>['ref'];
  title: string;
  onPress: () => void;
  disabled?: boolean;
  primary?: boolean;
  destructive?: boolean;
  selected?: boolean;
  expanded?: boolean;
  accessibilityLabel?: string;
}) {
  return (
    <Pressable
      ref={focusRef}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{
        disabled,
        ...(selected === undefined ? {} : { selected }),
        ...(expanded === undefined ? {} : { expanded }),
      }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        selected && styles.selectedButton,
        primary && styles.primary,
        destructive && styles.destructive,
        disabled && styles.disabled,
        pressed && styles.pressed,
      ]}>
      <Text style={styles.buttonText}>{title}</Text>
    </Pressable>
  );
}

export function ReadFeedback({
  loading,
  error,
  retry,
}: {
  loading: boolean;
  error: string;
  retry: () => void;
}) {
  return (
    <>
      {loading && (
        <View accessibilityLiveRegion="polite">
          <ActivityIndicator color="#ABA8FF" />
          <Text style={styles.text}>Cargando servidores y canales…</Text>
        </View>
      )}
      {Boolean(error) && (
        <View style={styles.errorBox}>
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
          <ServerButton title="Reintentar" onPress={retry} />
        </View>
      )}
    </>
  );
}
