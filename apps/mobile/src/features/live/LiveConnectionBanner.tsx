import { useLiveStatus } from '@discordia/shared';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';

/**
 * Tell the user the screen may be behind while the session socket is down.
 * Reconnection is automatic and its recovery re-reads what is shown, so this
 * is information only: it offers no refresh control.
 */
export function LiveConnectionBanner() {
  const { colors, spacing, fontSize } = useTheme();
  const insets = useSafeAreaInsets();
  if (useLiveStatus() !== 'reconnecting') return null;
  return (
    <View
      accessibilityLiveRegion="polite"
      accessibilityRole="alert"
      style={{
        alignItems: 'center',
        backgroundColor: colors.surface3,
        paddingTop: insets.top + spacing.xs,
        paddingBottom: spacing.xs,
        paddingHorizontal: spacing.md,
      }}>
      <Text style={{ color: colors.textStrong, fontSize: fontSize('caption') }}>
        Reconectando…
      </Text>
    </View>
  );
}
