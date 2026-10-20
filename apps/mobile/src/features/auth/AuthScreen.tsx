import { theme } from '../../components/ui/theme';
import { router } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';
import { PrimaryButton, StatusMessage, TextLink } from './components/AuthControls';
import { AuthField } from './components/AuthField';
import { AuthLayout } from './components/AuthLayout';
import {
  useLoginForm,
  useGoogleLogin,
  type GoogleLoginHandler,
  type LoginHandler,
} from '@discordia/shared';
import { destinationAfterAuthentication } from '../../core/nativeInvitation';
type AuthScreenProps = Readonly<{
  login: LoginHandler;
  googleLogin?: GoogleLoginHandler;
  active?: boolean;
}>;
function PasswordFields({ form }: { form: ReturnType<typeof useLoginForm> }) {
  return (
    <>
      <AuthField
        autoComplete="email"
        error={form.errors.email}
        keyboardType="email-address"
        label="Correo electrónico"
        textContentType="emailAddress"
        value={form.values.email}
        onChangeText={value => form.setField('email', value)}
      />
      <AuthField
        autoComplete="current-password"
        error={form.errors.password}
        label="Contraseña"
        secureTextEntry
        textContentType="password"
        value={form.values.password}
        onChangeText={value => form.setField('password', value)}
      />
    </>
  );
}

function GoogleAction({
  google,
  password,
  blocked,
}: {
  google: ReturnType<typeof useGoogleLogin>;
  password: string;
  blocked: boolean;
}) {
  return (
    <>
      <StatusMessage>{google.error}</StatusMessage>
      <PrimaryButton
        busy={blocked || google.busy}
        busyLabel="Conectando…"
        onPress={() => void google.submit(google.linkRequired ? password : undefined)}>
        {google.linkRequired
          ? 'Confirmar vínculo con mi contraseña'
          : 'Continuar con Google'}
      </PrimaryButton>
    </>
  );
}

export function AuthScreen({ login, googleLogin, active = true }: AuthScreenProps) {
  const form = useLoginForm(login, () =>
    router.replace(destinationAfterAuthentication()),
  );
  const google = useGoogleLogin(
    googleLogin,
    () => router.replace(destinationAfterAuthentication()),
    active,
  );
  return (
    <AuthLayout subtitle="¡Qué bueno verte de nuevo!" title="Tu gente te espera.">
      <PasswordFields form={form} />
      <View style={styles.startLink}>
        <TextLink onPress={() => router.push('/recover')}>
          ¿Olvidé mi contraseña?
        </TextLink>
      </View>
      <StatusMessage>{form.formError}</StatusMessage>
      <PrimaryButton
        busy={form.busy || google.busy}
        busyLabel="Ingresando…"
        onPress={() => {
          if (!google.busy) void form.submit();
        }}>
        Iniciar sesión
      </PrimaryButton>
      {googleLogin && (
        <GoogleAction
          google={google}
          password={form.values.password}
          blocked={form.busy}
        />
      )}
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
