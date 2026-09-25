import { router } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';
import { PrimaryButton, StatusMessage, TextLink } from './components/AuthControls';
import { AuthField } from './components/AuthField';
import { AuthLayout } from './components/AuthLayout';
import { useRegisterForm, type RegisterHandler } from '@discordia/shared';
import { destinationAfterAuthentication } from '../../core/nativeInvitation';

type RegisterScreenProps = Readonly<{ register: RegisterHandler }>;

export function RegisterScreen({ register }: RegisterScreenProps) {
  const { values, setField, errors, formError, busy, submit } = useRegisterForm(
    register,
    () => router.replace(destinationAfterAuthentication()),
  );
  const { username, email, password, confirmation } = values;

  return (
    <AuthLayout subtitle="Unite a la comunidad de Discordia" title="Crear cuenta">
      <AuthField
        autoComplete="username"
        error={errors.username}
        label="Nombre de usuario"
        onChangeText={value => setField('username', value)}
        textContentType="username"
        value={username}
      />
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
        autoComplete="new-password"
        error={errors.password}
        label="Contraseña"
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
      <PrimaryButton busy={busy} busyLabel="Creando cuenta…" onPress={submit}>
        Crear cuenta
      </PrimaryButton>
      <View style={styles.switchRow}>
        <Text style={styles.switchText}>¿Ya tenés cuenta? </Text>
        <TextLink onPress={() => router.replace('/')}>Iniciá sesión</TextLink>
      </View>
    </AuthLayout>
  );
}

const styles = StyleSheet.create({
  switchRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    marginTop: 24,
  },
  switchText: {
    color: '#A0A0AD',
    fontSize: 15,
  },
});
