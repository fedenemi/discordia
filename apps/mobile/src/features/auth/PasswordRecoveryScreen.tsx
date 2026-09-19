import { router } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';
import { PrimaryButton, StatusMessage, TextLink } from './components/AuthControls';
import { AuthField } from './components/AuthField';
import { AuthLayout } from './components/AuthLayout';
import {
  mockAuthAdapter,
  useRecoveryForm,
  useResetPasswordForm,
} from '@discordia/shared';
export function RecoveryScreen() {
  const { values, setField, errors, formError, busy, complete, submit } =
    useRecoveryForm(mockAuthAdapter);
  const { email } = values;

  return (
    <AuthLayout subtitle="Te ayudamos a volver" title="Recuperar acceso">
      {complete ? (
        <>
          <StatusMessage tone="success">
            Si existe una cuenta asociada, vas a recibir un enlace para recuperar el
            acceso.
          </StatusMessage>
          <PrimaryButton onPress={() => router.push('/reset-password')}>
            Probar enlace de recuperación
          </PrimaryButton>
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

export function ResetPasswordScreen() {
  const { values, setField, errors, formError, busy, complete, submit } =
    useResetPasswordForm(mockAuthAdapter);
  const { password, confirmation } = values;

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
    marginTop: 24,
  },
  intro: {
    marginBottom: 22,
    color: '#B4B4C0',
    fontSize: 16,
    lineHeight: 24,
  },
});
