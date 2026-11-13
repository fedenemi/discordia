import { useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  View,
  type KeyboardAvoidingViewProps,
} from 'react-native';

/** Android reports keyboard coordinates in the window, but avoidance measures its
 * frame inside the parent. Measure the actual chat origin so platform-status
 * banners and safe areas are included, without guessing a fixed header height.
 * Keep the measured wrapper outside avoidance so shrinking cannot change origin.
 */
export function MessageKeyboardView({
  topInset = 0,
  style,
  ...props
}: Omit<KeyboardAvoidingViewProps, 'behavior' | 'keyboardVerticalOffset'> & {
  topInset?: number;
}) {
  const container = useRef<View>(null);
  const [origin, setOrigin] = useState(topInset);
  return (
    <View
      ref={container}
      collapsable={false}
      style={[{ flex: 1 }, style]}
      onLayout={() => {
        if (Platform.OS === 'android')
          container.current?.measureInWindow?.((_x, y) => {
            if (Number.isFinite(y)) setOrigin(y);
          });
      }}>
      <KeyboardAvoidingView
        {...props}
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={Platform.OS === 'android' ? origin : 0}
      />
    </View>
  );
}
