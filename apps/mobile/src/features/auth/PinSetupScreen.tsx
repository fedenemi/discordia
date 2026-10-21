import { AccessibilityInfo, StyleSheet, Text, View } from 'react-native';

import {
  PIN_MAX_LENGTH,
  usePinEnrollmentForm,
  type PinEnrollmentHandler,
} from '@discordia/shared';

import { theme } from '../../components/ui/theme';
import { PrimaryButton, StatusMessage, TextLink } from './components/AuthControls';
import { AuthField } from './components/AuthField';
import { AuthLayout } from './components/AuthLayout';

type Props = Readonly<{
  back: () => void;
  enroll: PinEnrollmentHandler;
}>;

export function PinSetupScreen({ back, enroll }: Props) {
  const form = usePinEnrollmentForm(enroll, () => {
    AccessibilityInfo.announceForAccessibility(
      'Acceso por PIN configurado en este dispositivo.',
    );
  });

  if (form.complete) {
    return (
      <AuthLayout
        title="PIN configurado"
        subtitle="Esta instalación ya puede ofrecer el acceso por PIN.">
        <StatusMessage tone="success">
          La vinculación quedó guardada de forma segura en este dispositivo.
        </StatusMessage>
        <PrimaryButton onPress={back}>Volver a mi perfil</PrimaryButton>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Configurar acceso por PIN"
      subtitle="Elegí al menos 6 dígitos. El PIN funcionará solamente en esta instalación.">
      <AuthField
        autoComplete="off"
        disabled={form.busy}
        error={form.errors.pin}
        keyboardType="number-pad"
        label="PIN"
        maxLength={PIN_MAX_LENGTH}
        onChangeText={form.setPin}
        secureTextEntry
        value={form.pin}
      />
      <AuthField
        autoComplete="off"
        disabled={form.busy}
        error={form.errors.confirmation}
        keyboardType="number-pad"
        label="Confirmar PIN"
        maxLength={PIN_MAX_LENGTH}
        onChangeText={form.setConfirmation}
        secureTextEntry
        value={form.confirmation}
      />
      <Text style={styles.explanation}>
        Guardamos una credencial opaca en el almacenamiento seguro. El PIN no se guarda en
        el dispositivo.
      </Text>
      <StatusMessage>{form.formError}</StatusMessage>
      <PrimaryButton
        busy={form.busy}
        busyLabel="Configurando…"
        onPress={() => void form.submit()}>
        Configurar PIN
      </PrimaryButton>
      <View style={styles.cancel}>
        <TextLink disabled={form.busy} onPress={back} role="button">
          Cancelar
        </TextLink>
      </View>
    </AuthLayout>
  );
}

const styles = StyleSheet.create({
  explanation: {
    color: theme.colors.muted,
    fontSize: 13,
    lineHeight: 20,
    marginBottom: 16,
  },
  cancel: {
    alignItems: 'center',
    marginTop: 12,
  },
});
