import { StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';

import {
  useLoginForm,
  type LoginHandler,
  type PinAccountReference,
} from '@discordia/shared';

import { theme } from '../../components/ui/theme';
import { PrimaryButton, StatusMessage, TextLink } from './components/AuthControls';
import { AuthField } from './components/AuthField';
import { AuthLayout } from './components/AuthLayout';

type Props = Readonly<{
  login: LoginHandler;
  onAuthenticated: () => void;
  pinAccount?: PinAccountReference;
  pinStorageError: string;
  usePin: () => void;
}>;

export function PasswordLoginPanel({
  login,
  onAuthenticated,
  pinAccount,
  pinStorageError,
  usePin,
}: Props) {
  const form = useLoginForm(login, onAuthenticated);
  return (
    <AuthLayout subtitle="¡Qué bueno verte de nuevo!" title="Tu gente te espera.">
      <AuthField
        autoComplete="email"
        error={form.errors.email}
        keyboardType="email-address"
        label="Correo electrónico"
        onChangeText={value => form.setField('email', value)}
        textContentType="emailAddress"
        value={form.values.email}
      />
      <AuthField
        autoComplete="current-password"
        error={form.errors.password}
        label="Contraseña"
        onChangeText={value => form.setField('password', value)}
        secureTextEntry
        textContentType="password"
        value={form.values.password}
      />
      <View style={styles.startLink}>
        <TextLink onPress={() => router.push('/recover')}>
          ¿Olvidé mi contraseña?
        </TextLink>
      </View>
      <StatusMessage>{pinStorageError || form.formError}</StatusMessage>
      <PrimaryButton
        busy={form.busy}
        busyLabel="Ingresando…"
        onPress={() => void form.submit()}>
        Iniciar sesión
      </PrimaryButton>
      {pinAccount ? (
        <View style={styles.pinAlternative}>
          <TextLink onPress={usePin} role="button">
            Usar PIN para {pinAccount.user.displayName}
          </TextLink>
        </View>
      ) : null}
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
    marginBottom: 22,
    marginTop: -3,
  },
  pinAlternative: {
    alignItems: 'center',
    marginTop: 12,
  },
  switchRow: {
    alignItems: 'center',
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    marginTop: 24,
  },
  switchText: {
    color: theme.colors.muted,
    fontSize: 15,
  },
});
