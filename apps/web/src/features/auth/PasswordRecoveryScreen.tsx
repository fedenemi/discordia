import {
  useRecoveryForm,
  useResetPasswordForm,
  type PasswordRecoveryAdapter,
  type RecoveryCredentials,
} from '@discordia/shared';
import type { FormEvent } from 'react';
import { AuthCard } from './components/AuthCard';
import { AuthField } from './components/AuthField';
import { StatusMessage, SubmitButton } from './components/AuthFeedback';
import type { AuthRoute } from './routing';
type PasswordRecoveryScreenProps = Readonly<{
  adapter: PasswordRecoveryAdapter;
  navigate: (route: AuthRoute, replace?: boolean) => void;
}>;
export function RecoveryScreen({
  adapter,
  navigate,
}: PasswordRecoveryScreenProps) {
  const { values, setField, errors, formError, busy, complete, submit } =
    useRecoveryForm(adapter);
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

type ResetPasswordScreenProps = PasswordRecoveryScreenProps &
  Readonly<{ credentials?: RecoveryCredentials }>;

export function ResetPasswordScreen({
  adapter,
  credentials,
  navigate,
}: ResetPasswordScreenProps) {
  if (!credentials) {
    return (
      <AuthCard subtitle="Solicitá un enlace nuevo" title="Enlace no válido">
        <div className="success-panel">
          <StatusMessage>
            El enlace de recuperación está incompleto o ya no está disponible.
          </StatusMessage>
          <button
            className="primary-button"
            onClick={() => navigate('/recover', true)}
            type="button"
          >
            Solicitar otro enlace
          </button>
          <button
            className="text-link"
            onClick={() => navigate('/login', true)}
            type="button"
          >
            Volver al inicio de sesión
          </button>
        </div>
      </AuthCard>
    );
  }
  return (
    <PasswordResetForm
      adapter={adapter}
      credentials={credentials}
      navigate={navigate}
    />
  );
}

function PasswordResetForm({
  adapter,
  credentials,
  navigate,
}: PasswordRecoveryScreenProps &
  Readonly<{ credentials: RecoveryCredentials }>) {
  // The email has one Web entry point. An explicit native handoff preserves the
  // Web form when Android has no app handler, and keeps proof out of the query.
  const nativeLink = `discordia://reset-password#${new URLSearchParams({
    reset_id: credentials.resetId,
    token: credentials.token,
  })}`;
  const {
    values,
    setField,
    errors,
    formError,
    formErrorCode,
    busy,
    complete,
    submit,
  } = useResetPasswordForm(adapter, credentials);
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
          {formErrorCode !== 'invalid_recovery_link' ? (
            <a className="text-link text-link--start" href={nativeLink}>
              Abrir en la app de Android
            </a>
          ) : null}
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
          {formErrorCode === 'invalid_recovery_link' ? (
            <button
              className="text-link auth-card__back"
              onClick={() => navigate('/recover', true)}
              type="button"
            >
              Solicitar otro enlace
            </button>
          ) : null}
          <SubmitButton busy={busy} busyLabel="Actualizando…">
            Actualizar contraseña
          </SubmitButton>
        </form>
      )}
    </AuthCard>
  );
}
