import { useLiveStatus } from '@discordia/shared';
import { StyleSheet, Text, View } from 'react-native';

/**
 * Tell the user the screen may be behind while the session socket is down.
 * Reconnection is automatic and its recovery re-reads what is shown, so this
 * is information only: it offers no refresh control.
 */
export function LiveConnectionBanner() {
  return useLiveStatus() === 'reconnecting' ? (
    <View
      accessibilityLiveRegion="polite"
      accessibilityRole="alert"
      style={styles.banner}>
      <Text style={styles.text}>Reconectando…</Text>
    </View>
  ) : null;
}

const styles = StyleSheet.create({
  banner: {
    alignItems: 'center',
    backgroundColor: '#51487A',
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  text: { color: '#E9E8F2', fontSize: 12 },
});
