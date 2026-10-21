import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import {
  PIN_MAX_LENGTH,
  usePinLoginForm,
  type PinAccountReference,
  type PinLoginHandler,
} from '@discordia/shared';

import { PrimaryButton, StatusMessage, TextLink } from './components/AuthControls';
import { AuthField } from './components/AuthField';
import { AuthLayout } from './components/AuthLayout';

type Props = Readonly<{
  account: PinAccountReference;
  clearCredential?: () => Promise<void>;
  login: PinLoginHandler;
  onAuthenticated: () => void;
  onForgotten: () => void;
  onStorageError: (message: string) => void;
  usePassword: () => void;
}>;

export function PinLoginPanel(props: Props) {
  const form = usePinLoginForm(props.login, props.onAuthenticated);
  const [clearBusy, setClearBusy] = useState(false);

  async function forgetCredential(): Promise<void> {
    if (!props.clearCredential || clearBusy) return;
    setClearBusy(true);
    try {
      await props.clearCredential();
      form.setPin('');
      props.onForgotten();
    } catch {
      props.onStorageError(
        'No pudimos borrar la vinculación segura. Ingresá con correo y contraseña.',
      );
    } finally {
      setClearBusy(false);
    }
  }

  return (
    <AuthLayout
      subtitle={`Acceso vinculado para ${props.account.user.displayName} (${props.account.user.email}).`}
      title="Ingresá con tu PIN">
      <AuthField
        autoComplete="off"
        disabled={form.busy || Boolean(form.lockedUntil)}
        error={form.fieldError}
        keyboardType="number-pad"
        label="PIN de acceso"
        maxLength={PIN_MAX_LENGTH}
        onChangeText={form.setPin}
        secureTextEntry
        value={form.pin}
      />
      {form.lockedUntil ? <LockNotice retryAt={form.lockedUntil} /> : null}
      <StatusMessage>{form.formError}</StatusMessage>
      <PrimaryButton
        busy={form.busy}
        busyLabel="Ingresando…"
        disabled={Boolean(form.lockedUntil)}
        onPress={() => void form.submit()}>
        Ingresar con PIN
      </PrimaryButton>
      <View style={styles.switchRow}>
        <TextLink
          onPress={() => {
            form.setPin('');
            props.usePassword();
          }}
          role="button">
          Usar correo y contraseña
        </TextLink>
      </View>
      {props.clearCredential ? (
        <View style={styles.pinAlternative}>
          <TextLink
            disabled={clearBusy || form.busy}
            onPress={() => void forgetCredential()}
            role="button">
            {clearBusy
              ? 'Quitando acceso por PIN…'
              : 'Olvidar acceso por PIN en este dispositivo'}
          </TextLink>
        </View>
      ) : null}
    </AuthLayout>
  );
}

function LockNotice({ retryAt }: { retryAt: string }) {
  return (
    <Text accessibilityRole="alert" style={styles.lockedHint}>
      Users indicó un bloqueo temporal hasta {new Date(retryAt).toLocaleString('es-AR')}.
      La app no calcula ni adelanta ese límite.
    </Text>
  );
}

const styles = StyleSheet.create({
  switchRow: {
    alignItems: 'center',
    marginTop: 24,
  },
  pinAlternative: {
    alignItems: 'center',
    marginTop: 12,
  },
  lockedHint: {
    color: '#FFD0A8',
    fontSize: 13,
    lineHeight: 20,
    marginBottom: 12,
  },
});
