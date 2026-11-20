import { typography } from '@discordia/shared';
import type { Ref } from 'react';
import {
  Text as NativeText,
  TextInput as NativeTextInput,
  type TextInputProps,
  type TextProps,
} from 'react-native';

/**
 * The app's typeface. React Native has no inherited or global font, so every
 * text node gets the family here; screens import `Text` and `TextInput` from
 * this module instead of `react-native`. The family is registered natively by
 * the `expo-font` config plugin with one file per weight, which lets the
 * ordinary `fontWeight` style keep working. A build without the plugin simply
 * renders the system font. A caller's own `fontFamily` (`monoFamily`) still wins.
 */
const base = { fontFamily: typography.family } as const;

/** Fixed-width family for codes and links that are read character by character. */
export const monoFamily = typography.monoFamily;

export function Text({ style, ...rest }: TextProps) {
  return <NativeText {...rest} style={[base, style]} />;
}

type InputProps = TextInputProps & { ref?: Ref<NativeTextInput> };

export function TextInput({ style, ...rest }: InputProps) {
  return <NativeTextInput {...rest} style={[base, style]} />;
}
