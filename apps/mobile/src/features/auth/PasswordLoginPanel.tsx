import { StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';

import {
  useGoogleLogin,
  useLoginForm,
  type GoogleLoginHandler,
  type LoginHandler,
  type PinAccountReference,
} from '@discordia/shared';

import { theme } from '../../components/ui/theme';
import { PrimaryButton, StatusMessage, TextLink } from './components/AuthControls';
import { AuthField } from './components/AuthField';
import { AuthLayout } from './components/AuthLayout';
import { TwoFactorLoginPanel } from './TwoFactorLoginPanel';

type Props = Readonly<{
  active: boolean;
  googleLogin?: GoogleLoginHandler;
  login: LoginHandler;
  onAuthenticated: () => void;
  pinAccount?: PinAccountReference;
  pinStorageError: string;
  usePin: () => void;
}>;

function GoogleAction({
  blocked,
  google,
  password,
}: {
  blocked: boolean;
  google: ReturnType<typeof useGoogleLogin>;
  password: string;
}) {
  return (
    <>
      <StatusMessage>{google.error}</StatusMessage>
      <PrimaryButton
        busy={google.busy}
        busyLabel="Conectando…"
        disabled={blocked}
        onPress={() => void google.submit(google.linkRequired ? password : undefined)}>
        {google.linkRequired
          ? 'Confirmar vínculo con mi contraseña'
          : 'Continuar con Google'}
      </PrimaryButton>
    </>
  );
}

export function PasswordLoginPanel({
  active,
  googleLogin,
  login,
  onAuthenticated,
  pinAccount,
  pinStorageError,
  usePin,
}: Props) {
  const form = useLoginForm(login, onAuthenticated);
  const google = useGoogleLogin(googleLogin, onAuthenticated, active);
  if (form.twoFactor) return <TwoFactorLoginPanel form={form} />;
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
        disabled={google.busy}
        onPress={() => void form.submit()}>
        Iniciar sesión
      </PrimaryButton>
      {googleLogin ? (
        <GoogleAction
          blocked={form.busy}
          google={google}
          password={form.values.password}
        />
      ) : null}
      {pinAccount ? (
        <View style={styles.pinAlternative}>
          <TextLink disabled={form.busy || google.busy} onPress={usePin} role="button">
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
