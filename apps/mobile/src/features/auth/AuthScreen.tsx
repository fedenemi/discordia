import { theme } from '../../components/ui/theme';
import { router } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';
import { PrimaryButton, StatusMessage, TextLink } from './components/AuthControls';
import { AuthField } from './components/AuthField';
import { AuthLayout } from './components/AuthLayout';
import { useLoginForm, type LoginHandler } from '@discordia/shared';
import { destinationAfterAuthentication } from '../../core/nativeInvitation';
type AuthScreenProps = Readonly<{ login: LoginHandler }>;
export function AuthScreen({ login }: AuthScreenProps) {
  const { values, setField, errors, formError, busy, submit } = useLoginForm(login, () =>
    router.replace(destinationAfterAuthentication()),
  );
  const { email, password } = values;

  return (
    <AuthLayout subtitle="¡Qué bueno verte de nuevo!" title="Tu gente te espera.">
      <AuthField
        autoComplete="email"
        error={errors.email}
        keyboardType="email-address"
        label="Correo electrónico"
        onChangeText={value => setField('email', value)}
        textContentType="emailAddress"
        value={email}
      />
      <AuthField
        autoComplete="current-password"
        error={errors.password}
        label="Contraseña"
        onChangeText={value => setField('password', value)}
        secureTextEntry
        textContentType="password"
        value={password}
      />
      <View style={styles.startLink}>
        <TextLink onPress={() => router.push('/recover')}>
          ¿Olvidé mi contraseña?
        </TextLink>
      </View>
      <StatusMessage>{formError}</StatusMessage>
      <PrimaryButton busy={busy} busyLabel="Ingresando…" onPress={submit}>
        Iniciar sesión
      </PrimaryButton>
      <View style={styles.switchRow}>
        <Text style={styles.switchText}>¿Necesitás una cuenta? </Text>
        <TextLink onPress={() => router.push('/register')}>Registrarse</TextLink>
      </View>
    </AuthLayout>
  );
}

const styles = StyleSheet.create({
  startLink: {
    alignSelf: 'flex-start',
    marginTop: -3,
    marginBottom: 22,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    justifyContent: 'center',
    marginTop: 24,
  },
  switchText: {
    color: theme.colors.muted,
    fontSize: 15,
  },
});
