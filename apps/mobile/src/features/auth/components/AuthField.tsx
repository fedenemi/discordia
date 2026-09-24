import { useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';

type AuthFieldProps = Readonly<{
  autoComplete?: TextInputProps['autoComplete'];
  error?: string;
  keyboardType?: TextInputProps['keyboardType'];
  label: string;
  onChangeText: (value: string) => void;
  secureTextEntry?: boolean;
  textContentType?: TextInputProps['textContentType'];
  value: string;
}>;

export function AuthField({
  autoComplete,
  error,
  keyboardType,
  label,
  onChangeText,
  secureTextEntry,
  textContentType,
  value,
}: AuthFieldProps) {
  const [passwordVisible, setPasswordVisible] = useState(false);
  const isPassword = secureTextEntry === true;

  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <View>
        <TextInput
          accessibilityLabel={label}
          autoCapitalize="none"
          autoComplete={autoComplete}
          autoCorrect={false}
          keyboardType={keyboardType}
          onChangeText={onChangeText}
          secureTextEntry={isPassword && !passwordVisible}
          selectionColor="#7D84FF"
          style={[
            styles.input,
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
    marginBottom: 16,
  },
  label: {
    marginBottom: 9,
    color: '#B3B3C0',
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
  },
  input: {
    minHeight: 48,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: '#303145',
    borderRadius: 10,
    color: '#F8F8FC',
    backgroundColor: '#151522',
    fontSize: 16,
  },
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
