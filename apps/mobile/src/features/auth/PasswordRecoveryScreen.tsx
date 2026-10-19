import { router } from 'expo-router';
import { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { PrimaryButton, StatusMessage, TextLink } from './components/AuthControls';
import { AuthField } from './components/AuthField';
import { AuthLayout } from './components/AuthLayout';
import {
  useRecoveryForm,
  useResetPasswordForm,
  type PasswordRecoveryAdapter,
  type RecoveryCredentials,
} from '@discordia/shared';

export function RecoveryScreen({
  adapter,
}: Readonly<{ adapter: PasswordRecoveryAdapter }>) {
  const { values, setField, errors, formError, busy, complete, submit } =
    useRecoveryForm(adapter);
  const { email } = values;

  return (
    <AuthLayout subtitle="Te ayudamos a volver" title="Recuperar acceso">
      {complete ? (
        <>
          <StatusMessage tone="success">
            Si existe una cuenta asociada, vas a recibir un enlace para recuperar el
            acceso.
          </StatusMessage>
          <View style={styles.centerLink}>
            <TextLink onPress={() => router.replace('/')}>
              Volver al inicio de sesión
            </TextLink>
          </View>
        </>
      ) : (
        <>
          <Text style={styles.intro}>
            Ingresá el correo que usaste al crear tu cuenta.
          </Text>
          <AuthField
            autoComplete="email"
            error={errors.email}
            keyboardType="email-address"
            label="Correo electrónico"
            onChangeText={value => setField('email', value)}
            textContentType="emailAddress"
            value={email}
          />
          <StatusMessage>{formError}</StatusMessage>
          <PrimaryButton busy={busy} busyLabel="Enviando…" onPress={submit}>
            Enviar enlace
          </PrimaryButton>
          <View style={styles.centerLink}>
            <TextLink onPress={() => router.replace('/')}>
              Volver al inicio de sesión
            </TextLink>
          </View>
        </>
      )}
    </AuthLayout>
  );
}

export function ResetPasswordScreen({
  adapter,
  credentials,
  onComplete,
}: Readonly<{
  adapter: PasswordRecoveryAdapter;
  credentials?: RecoveryCredentials;
  onComplete?: () => void;
}>) {
  if (!credentials) {
    return (
      <AuthLayout subtitle="Solicitá un enlace nuevo" title="Enlace no válido">
        <StatusMessage>
          El enlace de recuperación está incompleto o ya no está disponible.
        </StatusMessage>
        <PrimaryButton onPress={() => router.replace('/recover')}>
          Solicitar otro enlace
        </PrimaryButton>
        <View style={styles.centerLink}>
          <TextLink onPress={() => router.replace('/')}>
            Volver al inicio de sesión
          </TextLink>
        </View>
      </AuthLayout>
    );
  }
  return (
    <PasswordResetForm
      adapter={adapter}
      credentials={credentials}
      onComplete={onComplete}
    />
  );
}

function PasswordResetForm({
  adapter,
  credentials,
  onComplete,
}: Readonly<{
  adapter: PasswordRecoveryAdapter;
  credentials: RecoveryCredentials;
  onComplete?: () => void;
}>) {
  const { values, setField, errors, formError, formErrorCode, busy, complete, submit } =
    useResetPasswordForm(adapter, credentials);
  const { password, confirmation } = values;

  useEffect(() => {
    if (complete) onComplete?.();
  }, [complete, onComplete]);

  return (
    <AuthLayout subtitle="Elegí una contraseña segura" title="Nueva contraseña">
      {complete ? (
        <>
          <StatusMessage tone="success">Tu contraseña fue actualizada.</StatusMessage>
          <PrimaryButton onPress={() => router.replace('/')}>
            Iniciar sesión
          </PrimaryButton>
        </>
      ) : (
        <>
          <AuthField
            autoComplete="new-password"
            error={errors.password}
            label="Nueva contraseña"
            onChangeText={value => setField('password', value)}
            secureTextEntry
            textContentType="newPassword"
            value={password}
          />
          <AuthField
            autoComplete="new-password"
            error={errors.confirmation}
            label="Confirmar contraseña"
            onChangeText={value => setField('confirmation', value)}
            secureTextEntry
            textContentType="newPassword"
            value={confirmation}
          />
          <StatusMessage>{formError}</StatusMessage>
          {formErrorCode === 'invalid_recovery_link' ? (
            <View style={styles.retryLink}>
              <TextLink onPress={() => router.replace('/recover')}>
                Solicitar otro enlace
              </TextLink>
            </View>
          ) : null}
          <PrimaryButton busy={busy} busyLabel="Actualizando…" onPress={submit}>
            Actualizar contraseña
          </PrimaryButton>
        </>
      )}
    </AuthLayout>
  );
}

const styles = StyleSheet.create({
  centerLink: {
    alignSelf: 'center',
    marginTop: 16,
  },
  retryLink: {
    alignSelf: 'center',
    marginBottom: 18,
  },
  intro: {
    marginBottom: 12,
    color: '#A9AEC4',
    fontSize: 14,
    lineHeight: 21,
  },
});
