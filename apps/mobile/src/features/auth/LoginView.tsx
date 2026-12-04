import {
  useGoogleLogin,
  useLoginForm,
  type GoogleLoginHandler,
  type LoginHandler,
} from '@discordia/shared';
import { useLayoutEffect, useState } from 'react';
import { View } from 'react-native';

import { Button, Field, LinkText } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import type { AuthView } from './AuthScreen';

type LoginForm = ReturnType<typeof useLoginForm>;
type Factor = NonNullable<LoginForm['twoFactor']>;
type Google = ReturnType<typeof useGoogleLogin>;

/** Form-level failure, announced to screen readers when it appears. */
export function FormError({ message }: { message?: string }) {
  const { colors } = useTheme();
  if (!message) return null;
  return (
    <Text accessibilityLiveRegion="polite" style={{ color: colors.danger }}>
      {message}
    </Text>
  );
}

export function Links({ children }: { children: React.ReactNode }) {
  const { spacing } = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'space-between',
        gap: spacing.md,
      }}>
      {children}
    </View>
  );
}

type PasswordStepProps = {
  form: LoginForm;
  google?: Google;
  pinAvailable: boolean;
  onNavigate: (view: AuthView) => void;
};

function PasswordStep({ form, google, pinAvailable, onNavigate }: PasswordStepProps) {
  return (
    <>
      <Field
        label="Correo electrónico"
        value={form.values.email}
        onChangeText={value => form.setField('email', value)}
        error={form.errors.email}
        autoCapitalize="none"
        autoComplete="email"
        keyboardType="email-address"
      />
      <Field
        label="Contraseña"
        value={form.values.password}
        onChangeText={value => form.setField('password', value)}
        error={form.errors.password}
        autoComplete="current-password"
        secureTextEntry
        onSubmitEditing={() => void form.submit()}
      />
      <Button
        label="Iniciar sesión"
        busy={form.busy}
        onPress={() => void form.submit()}
      />
      {google ? (
        <Button
          variant="ghost"
          label="Continuar con Google"
          busy={google.busy}
          onPress={() => void google.submit()}
        />
      ) : null}
      <Links>
        <LinkText label="Olvidé mi contraseña" onPress={() => onNavigate('recovery')} />
        <LinkText label="Crear una cuenta" onPress={() => onNavigate('register')} />
        {pinAvailable ? (
          <LinkText label="Entrar con PIN" onPress={() => onNavigate('pin')} />
        ) : null}
      </Links>
    </>
  );
}

function FactorStep({ factor }: { factor: Factor }) {
  const { colors } = useTheme();
  const totp = factor.method === 'totp';
  if (factor.recoveryAdvice) {
    // A used recovery code is spent; the user must see that before continuing.
    return (
      <>
        <Text style={{ color: colors.text }}>
          Usaste un código de recuperación. Ese código ya no sirve: guardá los restantes
          en un lugar seguro.
        </Text>
        <Button label="Continuar" onPress={factor.continueAfterRecovery} />
      </>
    );
  }
  return (
    <>
      <Field
        label={totp ? 'Código de 6 dígitos' : 'Código de recuperación'}
        value={factor.code}
        onChangeText={factor.setCode}
        error={factor.error}
        keyboardType={totp ? 'number-pad' : 'default'}
        autoCapitalize="characters"
        autoComplete="one-time-code"
        onSubmitEditing={() => void factor.submit()}
      />
      <Button label="Verificar" busy={factor.busy} onPress={() => void factor.submit()} />
      <Links>
        <LinkText
          label={totp ? 'Usar un código de recuperación' : 'Usar la app de autenticación'}
          onPress={() => factor.setMethod(totp ? 'recovery' : 'totp')}
        />
        <LinkText label="Volver" onPress={() => factor.cancel()} />
      </Links>
    </>
  );
}

/**
 * First Google sign-in for an existing password account: Users requires the
 * Discordia password once before linking the two identities.
 */
function LinkStep({ google }: { google: Google }) {
  const [password, setPassword] = useState('');
  return (
    <>
      <Field
        label="Contraseña de Discordia"
        value={password}
        onChangeText={setPassword}
        autoComplete="current-password"
        secureTextEntry
      />
      <Button
        label="Vincular y entrar"
        busy={google.busy}
        disabled={!password}
        onPress={() => void google.submit(password)}
      />
      <Links>
        <LinkText
          label="Volver"
          onPress={() => {
            setPassword('');
            google.cancel();
          }}
        />
      </Links>
    </>
  );
}

type LoginViewProps = {
  login: LoginHandler;
  googleLogin?: GoogleLoginHandler;
  pinAvailable: boolean;
  onNavigate: (view: AuthView) => void;
  onPasswordStep: (visible: boolean) => void;
};

/** Password sign-in with its second-factor step and the optional Google path. */
export function LoginView({
  login,
  googleLogin,
  pinAvailable,
  onNavigate,
  onPasswordStep,
}: LoginViewProps) {
  const form = useLoginForm(login, () => undefined);
  const google = useGoogleLogin(googleLogin, () => undefined);
  const passwordStep = !form.twoFactor && !google.linkRequired;
  useLayoutEffect(() => {
    onPasswordStep(passwordStep);
  }, [onPasswordStep, passwordStep]);

  function step() {
    if (form.twoFactor) return <FactorStep factor={form.twoFactor} />;
    if (google.linkRequired) return <LinkStep google={google} />;
    return (
      <PasswordStep
        form={form}
        google={googleLogin ? google : undefined}
        pinAvailable={pinAvailable}
        onNavigate={onNavigate}
      />
    );
  }

  return (
    <>
      {step()}
      <FormError message={form.formError || google.error} />
    </>
  );
}
