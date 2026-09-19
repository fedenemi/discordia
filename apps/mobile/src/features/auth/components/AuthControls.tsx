import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { ReactNode } from 'react';

export function PrimaryButton({
  busy = false,
  busyLabel,
  children,
  onPress,
}: Readonly<{
  busy?: boolean;
  busyLabel?: string;
  children: ReactNode;
  onPress: () => void;
}>) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.primaryButton,
        pressed && !busy ? styles.buttonPressed : undefined,
        busy ? styles.buttonDisabled : undefined,
      ]}>
      <Text style={styles.primaryButtonText}>{busy ? busyLabel : children}</Text>
    </Pressable>
  );
}

export function TextLink({
  children,
  onPress,
}: Readonly<{ children: ReactNode; onPress: () => void }>) {
  return (
    <Pressable accessibilityRole="link" hitSlop={10} onPress={onPress}>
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
    <View
      accessibilityLiveRegion="polite"
      style={[
        styles.status,
        tone === 'success' ? styles.statusSuccess : styles.statusError,
      ]}>
      <Text
        style={tone === 'success' ? styles.statusSuccessText : styles.statusErrorText}>
        {children}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  primaryButton: {
    minHeight: 58,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 6,
    borderRadius: 10,
    backgroundColor: '#5B63F6',
  },
  primaryButtonText: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '800',
    textAlign: 'center',
  },
  buttonPressed: {
    backgroundColor: '#6B72FF',
    transform: [{ scale: 0.99 }],
  },
  buttonDisabled: {
    opacity: 0.65,
  },
  link: {
    color: '#7E85FF',
    fontSize: 15,
    fontWeight: '600',
  },
  linkPressed: {
    color: '#A0A5FF',
    opacity: 0.85,
  },
  status: {
    marginBottom: 18,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderWidth: 1,
    borderRadius: 8,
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
