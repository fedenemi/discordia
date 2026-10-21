import { MotionView } from '../../../components/ui/MotionView';
import { MotionPressable as Pressable } from '../../../components/ui/MotionPressable';
import { theme } from '../../../components/ui/theme';
import { StyleSheet, Text } from 'react-native';
import type { ReactNode } from 'react';

export function PrimaryButton({
  busy = false,
  busyLabel,
  children,
  disabled = false,
  onPress,
}: Readonly<{
  busy?: boolean;
  busyLabel?: string;
  children: ReactNode;
  disabled?: boolean;
  onPress: () => void;
}>) {
  const unavailable = busy || disabled;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: unavailable, busy }}
      disabled={unavailable}
      onPress={onPress}
      style={({ pressed }) => [
        styles.primaryButton,
        pressed && !unavailable ? styles.buttonPressed : undefined,
        unavailable ? styles.buttonDisabled : undefined,
      ]}>
      <Text style={styles.primaryButtonText}>{busy ? busyLabel : children}</Text>
    </Pressable>
  );
}

export function TextLink({
  children,
  onPress,
  disabled,
  role = 'link',
}: Readonly<{
  children: ReactNode;
  onPress: () => void;
  disabled?: boolean;
  role?: 'button' | 'link';
}>) {
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      hitSlop={10}
      onPress={onPress}
      style={styles.linkTarget}>
      {({ pressed }) => (
        <Text style={[styles.link, pressed ? styles.linkPressed : undefined]}>
          {children}
        </Text>
      )}
    </Pressable>
  );
}

export function StatusMessage({
  children,
  tone = 'error',
}: Readonly<{ children?: ReactNode; tone?: 'error' | 'success' }>) {
  if (!children) return null;
  return (
    <MotionView
      distance={0}
      accessibilityRole={tone === 'error' ? 'alert' : undefined}
      accessibilityLiveRegion="polite"
      style={[
        styles.status,
        tone === 'success' ? styles.statusSuccess : styles.statusError,
      ]}>
      <Text
        style={tone === 'success' ? styles.statusSuccessText : styles.statusErrorText}>
        {children}
      </Text>
    </MotionView>
  );
}

const styles = StyleSheet.create({
  primaryButton: {
    minHeight: 48,
    paddingHorizontal: 16,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 6,
    borderRadius: theme.radius.control,
    backgroundColor: theme.colors.action,
  },
  primaryButtonText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
    textAlign: 'center',
  },
  buttonPressed: {
    backgroundColor: theme.colors.actionHover,
    transform: [{ scale: 0.99 }],
  },
  buttonDisabled: {
    opacity: 0.65,
  },
  linkTarget: { minHeight: 48, minWidth: 48, justifyContent: 'center' },
  link: {
    color: '#AFB4FF',
    fontSize: 15,
    fontWeight: '600',
  },
  linkPressed: {
    color: '#A0A5FF',
    opacity: 0.85,
  },
  status: {
    marginBottom: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderWidth: 1,
    borderRadius: 12,
  },
  statusError: {
    borderColor: '#66363F',
    backgroundColor: '#24161E',
  },
  statusSuccess: {
    borderColor: '#285C48',
    backgroundColor: '#14251F',
  },
  statusErrorText: {
    color: '#FFB0B5',
    fontSize: 14,
    lineHeight: 20,
  },
  statusSuccessText: {
    color: '#8FE0B7',
    fontSize: 14,
    lineHeight: 20,
  },
});
