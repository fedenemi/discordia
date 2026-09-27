import { useCallback, useEffect, useRef, type PropsWithChildren } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  type ScrollViewProps,
} from 'react-native';

/**
 * Keep form content scrollable inside the space left by the software keyboard.
 *
 * Android already resizes Discordia's native window, while the explicit height
 * behavior also covers Expo and device combinations where the focused field
 * would otherwise remain behind the keyboard. iOS uses padding and automatic
 * keyboard insets. Callers keep ownership of their content spacing and focus
 * order; this component only provides the shared viewport behavior.
 */
export function KeyboardAwareScrollView({
  children,
  onFocus,
  ...props
}: PropsWithChildren<ScrollViewProps>) {
  const scrollView = useRef<ScrollView>(null);
  const focusedInput = useRef<unknown>(null);
  const delayedReveal = useRef<ReturnType<typeof setTimeout> | null>(null);
  const revealInput = useCallback((target: unknown) => {
    if (!target) return;
    scrollView.current?.scrollResponderScrollNativeHandleToKeyboard(target, 24, true);
  }, []);

  useEffect(
    () => () => {
      if (delayedReveal.current) clearTimeout(delayedReveal.current);
    },
    [],
  );

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      style={styles.viewport}>
      <ScrollView
        ref={scrollView}
        automaticallyAdjustKeyboardInsets
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        keyboardShouldPersistTaps="handled"
        {...props}
        onFocus={event => {
          focusedInput.current = event.target;
          onFocus?.(event);
          revealInput(event.target);
          if (delayedReveal.current) clearTimeout(delayedReveal.current);
          delayedReveal.current = setTimeout(
            () => revealInput(focusedInput.current),
            300,
          );
        }}>
        {children}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  viewport: { flex: 1 },
});
