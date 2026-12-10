import {
  PIN_MAX_LENGTH,
  usePinEnrollmentForm,
  usePinLoginForm,
  type PinAccountReference,
  type PinEnrollmentHandler,
  type PinLoginHandler,
} from '@discordia/shared';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { Avatar, Button, Field, LinkText } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import type { AuthView } from './AuthScreen';
import { FormError, Links } from './LoginView';

const lockTime = new Intl.DateTimeFormat('es-AR', { timeStyle: 'short' });

const pinField = {
  keyboardType: 'number-pad',
  secureTextEntry: true,
  maxLength: PIN_MAX_LENGTH,
  autoComplete: 'off',
} as const;

type PinLoginViewProps = {
  account: PinAccountReference;
  login: PinLoginHandler;
  onNavigate: (view: AuthView) => void;
};

/**
 * Return to the account linked to this device with a PIN instead of the
 * password. After too many wrong attempts the server locks the PIN; the field
 * then stays closed and the password path remains available.
 */
export function PinLoginView({ account, login, onNavigate }: PinLoginViewProps) {
  const { colors, spacing, fontSize } = useTheme();
  const form = usePinLoginForm(login, () => undefined);
  const locked = Boolean(form.lockedUntil);
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
        <Avatar name={account.user.displayName} size={40} />
        <Text
          numberOfLines={1}
          style={{
            flex: 1,
            color: colors.textStrong,
            fontSize: fontSize('title'),
            fontWeight: '700',
          }}>
          {account.user.displayName}
        </Text>
      </View>
      <Field
        {...pinField}
        label="PIN"
        value={form.pin}
        onChangeText={form.setPin}
        error={form.fieldError}
        editable={!locked}
        onSubmitEditing={() => void form.submit()}
      />
      <Button
        label="Entrar"
        busy={form.busy}
        disabled={locked}
        onPress={() => void form.submit()}
      />
      <FormError message={form.formError} />
      {form.lockedUntil ? (
        <Text style={{ color: colors.textMuted }}>
          Podés volver a intentar a las {lockTime.format(new Date(form.lockedUntil))}.
        </Text>
      ) : null}
      <Links>
        <LinkText label="Usar correo y contraseña" onPress={() => onNavigate('login')} />
      </Links>
    </>
  );
}

function EnrollmentForm({
  enroll,
  onDone,
}: {
  enroll: PinEnrollmentHandler;
  onDone: () => void;
}) {
  const form = usePinEnrollmentForm(enroll, onDone);
  return (
    <>
      <Field
        {...pinField}
        label="PIN nuevo (6 dígitos o más)"
        value={form.pin}
        onChangeText={form.setPin}
        error={form.errors.pin}
      />
      <Field
        {...pinField}
        label="Repetí el PIN"
        value={form.confirmation}
        onChangeText={form.setConfirmation}
        error={form.errors.confirmation}
        onSubmitEditing={() => void form.submit()}
      />
      <Button label="Guardar PIN" busy={form.busy} onPress={() => void form.submit()} />
      <FormError message={form.formError} />
    </>
  );
}

export type PinSettingsProps = {
  /** Id of the signed-in user; a PIN linked to another account is not theirs. */
  userId: string;
  readAccount: () => Promise<PinAccountReference | undefined>;
  enroll: PinEnrollmentHandler;
  remove: () => Promise<void>;
};

/**
 * PIN access for this device, managed from the account panel. Enrolling links
 * the device to the current account; removing only forgets the local link, so
 * the password keeps working everywhere.
 */
export function PinSettings({ userId, readAccount, enroll, remove }: PinSettingsProps) {
  const { colors, spacing, fontSize } = useTheme();
  const [state, setState] = useState<'loading' | 'off' | 'editing' | 'on'>('loading');

  useEffect(() => {
    let current = true;
    readAccount()
      .then(account => current && setState(account?.userId === userId ? 'on' : 'off'))
      .catch(() => current && setState('off'));
    return () => {
      current = false;
    };
  }, [readAccount, userId]);

  if (state === 'loading') return null;
  return (
    <View style={{ gap: spacing.md }}>
      <Text
        style={{
          color: colors.textMuted,
          fontSize: fontSize('caption'),
          fontWeight: '700',
          textTransform: 'uppercase',
        }}>
        Acceso con PIN
      </Text>
      {state === 'editing' ? (
        <>
          <EnrollmentForm enroll={enroll} onDone={() => setState('on')} />
          <LinkText label="Cancelar" onPress={() => setState('off')} />
        </>
      ) : state === 'on' ? (
        <Button
          variant="ghost"
          label="Quitar PIN de este dispositivo"
          onPress={() => void remove().then(() => setState('off'))}
        />
      ) : (
        <Button
          variant="ghost"
          label="Configurar PIN"
          onPress={() => setState('editing')}
        />
      )}
    </View>
  );
}
