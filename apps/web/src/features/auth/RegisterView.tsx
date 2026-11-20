import { useRegisterForm, type RegisterHandler } from '@discordia/shared';
import { motion } from 'motion/react';
import type { FormEvent } from 'react';

import { spring } from '../../design/motion';
import { Button, Field } from '../../design/primitives';
import type { AuthView } from './AuthScreen';
import { LinkButton } from './LoginView';

type RegisterViewProps = {
  register: RegisterHandler;
  onNavigate: (view: AuthView) => void;
};

/**
 * Account creation. The shared hook refuses to resend an unchanged failed form,
 * which matters after a gateway timeout: the account may already exist, so the
 * message sends the user to sign in rather than to retry.
 */
export function RegisterView({ register, onNavigate }: RegisterViewProps) {
  const form = useRegisterForm(register, () => undefined);

  function submit(event: FormEvent) {
    event.preventDefault();
    void form.submit();
  }

  return (
    <form className="auth__fields" onSubmit={submit} noValidate>
      <div className="auth__progress" aria-hidden="true">
        <motion.span
          animate={{ scaleX: form.progress }}
          transition={spring('smooth')}
        />
      </div>
      <RegisterFields form={form} />
      <Button type="submit" busy={form.busy} disabled={form.retryBlocked}>
        Crear cuenta
      </Button>
      {form.formError ? (
        <p className="auth__error" role="alert">
          {form.formError}
        </p>
      ) : null}
      <div className="auth__links">
        <LinkButton onClick={() => onNavigate('login')}>
          Ya tengo una cuenta
        </LinkButton>
      </div>
    </form>
  );
}

function RegisterFields({
  form,
}: {
  form: ReturnType<typeof useRegisterForm>;
}) {
  return (
    <>
      <Field
        label="Nombre de usuario"
        autoComplete="username"
        value={form.values.username}
        onChange={(event) => form.setField('username', event.target.value)}
        error={form.errors.username}
        autoFocus
      />
      <Field
        label="Correo electrónico"
        type="email"
        autoComplete="email"
        value={form.values.email}
        onChange={(event) => form.setField('email', event.target.value)}
        error={form.errors.email}
      />
      <Field
        label="Contraseña"
        type="password"
        autoComplete="new-password"
        value={form.values.password}
        onChange={(event) => form.setField('password', event.target.value)}
        error={form.errors.password}
      />
      <Field
        label="Repetí la contraseña"
        type="password"
        autoComplete="new-password"
        value={form.values.confirmation}
        onChange={(event) => form.setField('confirmation', event.target.value)}
        error={form.errors.confirmation}
      />
    </>
  );
}
