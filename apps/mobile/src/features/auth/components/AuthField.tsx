import { ActivityTextInput as TextInput } from '../../../components/ui/ActivityTextInput';
import { MotionPressable as Pressable } from '../../../components/ui/MotionPressable';
import { theme } from '../../../components/ui/theme';
import { useState } from 'react';
import { StyleSheet, Text, View, type TextInputProps } from 'react-native';

type AuthFieldProps = Readonly<{
  autoComplete?: TextInputProps['autoComplete'];
  autoCapitalize?: TextInputProps['autoCapitalize'];
  error?: string;
  disabled?: boolean;
  keyboardType?: TextInputProps['keyboardType'];
  label: string;
  maxLength?: number;
  onChangeText: (value: string) => void;
  secureTextEntry?: boolean;
  textContentType?: TextInputProps['textContentType'];
  value: string;
}>;

export function AuthField({
  autoComplete,
  autoCapitalize = 'none',
  error,
  disabled,
  keyboardType,
  label,
  maxLength,
  onChangeText,
  secureTextEntry,
  textContentType,
  value,
}: AuthFieldProps) {
  const [focused, setFocused] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const isPassword = secureTextEntry === true;

  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <View>
        <TextInput
          accessibilityLabel={label}
          accessibilityState={{ disabled: Boolean(disabled) }}
          autoCapitalize={autoCapitalize}
          autoComplete={autoComplete}
          autoCorrect={false}
          editable={!disabled}
          keyboardType={keyboardType}
          maxLength={maxLength}
          onChangeText={onChangeText}
          secureTextEntry={isPassword && !passwordVisible}
          selectionColor="#7D84FF"
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          style={[
            styles.input,
            focused && styles.inputFocused,
            disabled && { opacity: 0.6 },
            isPassword ? styles.passwordInput : undefined,
            error ? styles.inputError : undefined,
          ]}
          textContentType={textContentType}
          value={value}
        />
        {isPassword ? (
          <Pressable
            accessibilityLabel={passwordVisible ? `Ocultar ${label}` : `Mostrar ${label}`}
            accessibilityRole="button"
            accessibilityState={{ disabled: Boolean(disabled) }}
            disabled={disabled}
            hitSlop={8}
            onPress={() => setPasswordVisible(visible => !visible)}
            style={styles.visibilityButton}>
            <Text style={styles.visibilityText}>
              {passwordVisible ? 'Ocultar' : 'Mostrar'}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {error ? (
        <Text accessibilityLiveRegion="polite" style={styles.fieldError}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: {
    marginBottom: 14,
  },
  label: {
    marginBottom: 6,
    color: theme.colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  input: {
    minHeight: 48,
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.control,
    color: theme.colors.text,
    backgroundColor: theme.colors.input,
    fontSize: 16,
  },
  inputFocused: { borderColor: theme.colors.brand },
  inputError: {
    borderColor: '#F06D76',
  },
  passwordInput: {
    paddingRight: 88,
  },
  visibilityButton: {
    bottom: 0,
    justifyContent: 'center',
    paddingHorizontal: 10,
    position: 'absolute',
    right: 6,
    top: 0,
  },
  visibilityText: {
    color: '#ABA8FF',
    fontSize: 13,
    fontWeight: '800',
  },
  fieldError: {
    marginTop: 7,
    color: '#FF9299',
    fontSize: 13,
    lineHeight: 18,
  },
});
