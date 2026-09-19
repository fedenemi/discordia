import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { styles } from './styles';

export function ServerButton({
  title,
  onPress,
  disabled = false,
  primary = false,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  primary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        primary && styles.primary,
        disabled && styles.disabled,
        pressed && styles.pressed,
      ]}>
      <Text style={styles.buttonText}>{title}</Text>
    </Pressable>
  );
}

export function ReadFeedback({
  loading,
  error,
  retry,
}: {
  loading: boolean;
  error: string;
  retry: () => void;
}) {
  return (
    <>
      {loading && (
        <View accessibilityLiveRegion="polite">
          <ActivityIndicator color="#ABA8FF" />
          <Text style={styles.text}>Cargando servidores y canales…</Text>
        </View>
      )}
      {Boolean(error) && (
        <View style={styles.errorBox}>
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
          <ServerButton title="Reintentar" onPress={retry} />
        </View>
      )}
    </>
  );
}
