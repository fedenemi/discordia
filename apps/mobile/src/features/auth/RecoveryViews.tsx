import {
  useRecoveryForm,
  useResetPasswordForm,
  type PasswordRecoveryAdapter,
  type RecoveryCredentials,
} from '@discordia/shared';

import { Button, Field, LinkText } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import type { AuthView } from './AuthScreen';
import { FormError, Links } from './LoginView';

type Navigate = (view: AuthView) => void;

function Done({ text, onNavigate }: { text: string; onNavigate: Navigate }) {
  const { colors } = useTheme();
  return (
    <>
      <Text accessibilityLiveRegion="polite" style={{ color: colors.text }}>
        {text}
      </Text>
      <Button label="Ir a iniciar sesión" onPress={() => onNavigate('login')} />
    </>
  );
}

/**
 * Ask for a recovery link. The confirmation is the same whether or not the
 * address has an account, because the backend never reveals that.
 */
export function RecoveryView({
  adapter,
  onNavigate,
}: {
  adapter: PasswordRecoveryAdapter;
  onNavigate: Navigate;
}) {
  const form = useRecoveryForm(adapter);
  if (form.complete) {
    return (
      <Done
        text="Si ese correo tiene una cuenta, te enviamos un enlace para elegir una contraseña nueva."
        onNavigate={onNavigate}
      />
    );
  }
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
        onSubmitEditing={() => void form.submit()}
      />
      <Button label="Enviar enlace" busy={form.busy} onPress={() => void form.submit()} />
      <FormError message={form.formError} />
      <Links>
        <LinkText label="Volver" onPress={() => onNavigate('login')} />
      </Links>
    </>
  );
}

function ResetFields({ form }: { form: ReturnType<typeof useResetPasswordForm> }) {
  return (
    <>
      <Field
        label="Contraseña nueva"
        value={form.values.password}
        onChangeText={value => form.setField('password', value)}
        error={form.errors.password}
        autoComplete="new-password"
        secureTextEntry
      />
      <Field
        label="Repetí la contraseña"
        value={form.values.confirmation}
        onChangeText={value => form.setField('confirmation', value)}
        error={form.errors.confirmation}
        autoComplete="new-password"
        secureTextEntry
      />
    </>
  );
}

/**
 * Choose a new password with the proof from the emailed link. A successful
 * reset never signs in: the user proves the new password on the login view.
 */
export function ResetView({
  adapter,
  credentials,
  onNavigate,
}: {
  adapter: PasswordRecoveryAdapter;
  credentials: RecoveryCredentials;
  onNavigate: Navigate;
}) {
  const form = useResetPasswordForm(adapter, credentials);
  if (form.complete) {
    return (
      <Done
        text="Tu contraseña fue actualizada. Ya podés iniciar sesión."
        onNavigate={onNavigate}
      />
    );
  }
  return (
    <>
      <ResetFields form={form} />
      <Button
        label="Guardar contraseña"
        busy={form.busy}
        onPress={() => void form.submit()}
      />
      <FormError message={form.formError} />
      <Links>
        {form.formErrorCode === 'invalid_recovery_link' ? (
          <LinkText
            label="Pedir un enlace nuevo"
            onPress={() => onNavigate('recovery')}
          />
        ) : null}
        <LinkText label="Volver" onPress={() => onNavigate('login')} />
      </Links>
    </>
  );
}
