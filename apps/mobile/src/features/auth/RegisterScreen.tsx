import { theme } from '../../components/ui/theme';
import { useRef } from 'react';
import { router } from 'expo-router';
import { Keyboard, StyleSheet, Text, View } from 'react-native';
import { StatusMessage, TextLink } from './components/AuthControls';
import { RegistrationCharge } from './RegistrationCharge';
import { useRegistrationEnergy, type EnergyOrigin } from './RegistrationEnergy';
import { AuthField } from './components/AuthField';
import { AuthLayout } from './components/AuthLayout';
import { useRegisterForm, type RegisterHandler } from '@discordia/shared';
import { destinationAfterAuthentication } from '../../core/nativeInvitation';

type RegisterScreenProps = Readonly<{ register: RegisterHandler }>;

export function RegisterScreen({ register }: RegisterScreenProps) {
  const button = useRef<View>(null);
  const origin = useRef<EnergyOrigin | undefined>(undefined);
  const celebrate = useRegistrationEnergy();
  const {
    values,
    setField,
    errors,
    formError,
    busy,
    submit,
    ready,
    progress,
    retryBlocked,
    complete,
  } = useRegisterForm(register, () => {
    const destination = destinationAfterAuthentication();
    celebrate(origin.current, () => router.replace(destination), destination === '/home');
  });
  const { username, email, password, confirmation } = values;
  function handleSubmit() {
    Keyboard.dismiss();
    button.current?.measureInWindow((x, y, width, height) => {
      origin.current = { x: x + width / 2, y: y + height / 2 };
    });
    if (ready) void submit();
  }

  return (
    <AuthLayout subtitle="Unite a la comunidad de Discordia" title="Crear cuenta">
      <AuthField
        disabled={busy || complete}
        autoComplete="username"
        error={errors.username}
        label="Nombre de usuario"
        onChangeText={value => setField('username', value)}
        textContentType="username"
        value={username}
      />
      <AuthField
        disabled={busy || complete}
        autoComplete="email"
        error={errors.email}
        keyboardType="email-address"
        label="Correo electrónico"
        onChangeText={value => setField('email', value)}
        textContentType="emailAddress"
        value={email}
      />
      <AuthField
        disabled={busy || complete}
        autoComplete="new-password"
        error={errors.password}
        label="Contraseña"
        onChangeText={value => setField('password', value)}
        secureTextEntry
        textContentType="newPassword"
        value={password}
      />
      <AuthField
        disabled={busy || complete}
        autoComplete="new-password"
        error={errors.confirmation}
        label="Confirmar contraseña"
        onChangeText={value => setField('confirmation', value)}
        secureTextEntry
        textContentType="newPassword"
        value={confirmation}
      />
      <StatusMessage>{formError}</StatusMessage>
      <RegistrationCharge
        buttonRef={button}
        progress={progress}
        ready={ready}
        busy={busy}
        blocked={retryBlocked}
        complete={complete}
        onPress={handleSubmit}
      />
      <View style={styles.switchRow}>
        <Text style={styles.switchText}>¿Ya tenés cuenta? </Text>
        <TextLink disabled={busy || complete} onPress={() => router.replace('/')}>
          Iniciá sesión
        </TextLink>
      </View>
    </AuthLayout>
  );
}

const styles = StyleSheet.create({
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
