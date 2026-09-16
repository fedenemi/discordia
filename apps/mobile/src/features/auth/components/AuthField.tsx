import { StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';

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
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        autoCapitalize="none"
        autoComplete={autoComplete}
        autoCorrect={false}
        keyboardType={keyboardType}
        onChangeText={onChangeText}
        secureTextEntry={secureTextEntry}
        selectionColor="#7D84FF"
        style={[styles.input, error ? styles.inputError : undefined]}
        textContentType={textContentType}
        value={value}
      />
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
    marginBottom: 20,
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
    minHeight: 60,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: '#303145',
    borderRadius: 10,
    color: '#F8F8FC',
    backgroundColor: '#151522',
    fontSize: 17,
  },
  inputError: {
    borderColor: '#F06D76',
  },
  fieldError: {
    marginTop: 7,
    color: '#FF9299',
    fontSize: 13,
    lineHeight: 18,
  },
});
