import {
  recoveryAppLink,
  useRecoveryForm,
  useResetPasswordForm,
  type PasswordRecoveryAdapter,
  type RecoveryCredentials,
} from '@discordia/shared';
import type { FormEvent } from 'react';

import { Button, Field } from '../../design/primitives';
import { AppHandoff } from './AppHandoff';
import type { AuthView } from './AuthScreen';
import { LinkButton } from './LoginView';

type Navigate = (view: AuthView) => void;

function Done({ text, onNavigate }: { text: string; onNavigate: Navigate }) {
  return (
    <div className="auth__fields">
      <p role="status">{text}</p>
      <Button type="button" onClick={() => onNavigate('login')}>
        Ir a iniciar sesión
      </Button>
    </div>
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

  function submit(event: FormEvent) {
    event.preventDefault();
    void form.submit();
  }

  return (
    <form className="auth__fields" onSubmit={submit} noValidate>
      <Field
        label="Correo electrónico"
        type="email"
        autoComplete="email"
        value={form.values.email}
        onChange={(event) => form.setField('email', event.target.value)}
        error={form.errors.email}
        autoFocus
      />
      <Button type="submit" busy={form.busy}>
        Enviar enlace
      </Button>
      {form.formError ? (
        <p className="auth__error" role="alert">
          {form.formError}
        </p>
      ) : null}
      <div className="auth__links">
        <LinkButton onClick={() => onNavigate('login')}>Volver</LinkButton>
      </div>
    </form>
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

  function submit(event: FormEvent) {
    event.preventDefault();
    void form.submit();
  }

  return (
    <form className="auth__fields" onSubmit={submit} noValidate>
      <Field
        label="Contraseña nueva"
        type="password"
        autoComplete="new-password"
        value={form.values.password}
        onChange={(event) => form.setField('password', event.target.value)}
        error={form.errors.password}
        autoFocus
      />
      <Field
        label="Repetí la contraseña"
        type="password"
        autoComplete="new-password"
        value={form.values.confirmation}
        onChange={(event) => form.setField('confirmation', event.target.value)}
        error={form.errors.confirmation}
      />
      <Button type="submit" busy={form.busy}>
        Guardar contraseña
      </Button>
      {form.formError ? (
        <p className="auth__error" role="alert">
          {form.formError}
        </p>
      ) : null}
      <div className="auth__links">
        {form.formErrorCode === 'invalid_recovery_link' ? (
          <LinkButton onClick={() => onNavigate('recovery')}>
            Pedir un enlace nuevo
          </LinkButton>
        ) : null}
        <LinkButton onClick={() => onNavigate('login')}>Volver</LinkButton>
        <AppHandoff href={recoveryAppLink(credentials)}>
          Abrir en la app de Android
        </AppHandoff>
      </div>
    </form>
  );
}
