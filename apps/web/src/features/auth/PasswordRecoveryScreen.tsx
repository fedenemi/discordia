import {
  mockAuthAdapter,
  useRecoveryForm,
  useResetPasswordForm,
} from '@discordia/shared';
import type { FormEvent } from 'react';
import { AuthCard } from './components/AuthCard';
import { AuthField } from './components/AuthField';
import { StatusMessage, SubmitButton } from './components/AuthFeedback';
import type { AuthRoute } from './routing';
type PasswordRecoveryScreenProps = Readonly<{
  navigate: (route: AuthRoute, replace?: boolean) => void;
}>;
export function RecoveryScreen({ navigate }: PasswordRecoveryScreenProps) {
  const { values, setField, errors, formError, busy, complete, submit } =
    useRecoveryForm(mockAuthAdapter);
  const { email } = values;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit();
  }

  return (
    <AuthCard subtitle="Te ayudamos a volver" title="Recuperar acceso">
      {complete ? (
        <div className="success-panel">
          <StatusMessage tone="success">
            Si existe una cuenta asociada, vas a recibir un enlace para
            recuperar el acceso.
          </StatusMessage>
          <button
            className="primary-button"
            onClick={() => navigate('/reset-password')}
            type="button"
          >
            Probar enlace de recuperación
          </button>
          <button
            className="text-link"
            onClick={() => navigate('/login')}
            type="button"
          >
            Volver al inicio de sesión
          </button>
        </div>
      ) : (
        <form noValidate onSubmit={handleSubmit}>
          <p className="form-intro">
            Ingresá el correo que usaste al crear tu cuenta.
          </p>
          <AuthField
            autoComplete="email"
            error={errors.email}
            label="Correo electrónico"
            name="email"
            onChange={(value) => setField('email', value)}
            type="email"
            value={email}
          />
          <StatusMessage>{formError}</StatusMessage>
          <SubmitButton busy={busy} busyLabel="Enviando…">
            Enviar enlace
          </SubmitButton>
          <button
            className="text-link auth-card__back"
            onClick={() => navigate('/login')}
            type="button"
          >
            Volver al inicio de sesión
          </button>
        </form>
      )}
    </AuthCard>
  );
}

export function ResetPasswordScreen({ navigate }: PasswordRecoveryScreenProps) {
  const { values, setField, errors, formError, busy, complete, submit } =
    useResetPasswordForm(mockAuthAdapter);
  const { password, confirmation } = values;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit();
  }

  return (
    <AuthCard subtitle="Elegí una contraseña segura" title="Nueva contraseña">
      {complete ? (
        <div className="success-panel">
          <StatusMessage tone="success">
            Tu contraseña fue actualizada.
          </StatusMessage>
          <button
            className="primary-button"
            onClick={() => navigate('/login', true)}
            type="button"
          >
            Iniciar sesión
          </button>
        </div>
      ) : (
        <form noValidate onSubmit={handleSubmit}>
          <AuthField
            autoComplete="new-password"
            error={errors.password}
            label="Nueva contraseña"
            name="password"
            onChange={(value) => setField('password', value)}
            type="password"
            value={password}
          />
          <AuthField
            autoComplete="new-password"
            error={errors.confirmation}
            label="Confirmar contraseña"
            name="confirmation"
            onChange={(value) => setField('confirmation', value)}
            type="password"
            value={confirmation}
          />
          <StatusMessage>{formError}</StatusMessage>
          <SubmitButton busy={busy} busyLabel="Actualizando…">
            Actualizar contraseña
          </SubmitButton>
        </form>
      )}
    </AuthCard>
  );
}
