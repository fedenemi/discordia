import { useRef, type FormEvent } from 'react';
import { AuthCard } from './components/AuthCard';
import { AuthField } from './components/AuthField';
import { StatusMessage } from './components/AuthFeedback';
import {
  RegistrationCharge,
  useRegistrationEnergy,
} from './RegistrationEnergy';
import type { AuthRoute } from './routing';
import { useRegisterForm, type RegisterHandler } from '@discordia/shared';
type RegisterScreenProps = Readonly<{
  navigate: (route: AuthRoute, replace?: boolean) => void;
  register: RegisterHandler;
  dashboardDestination?: boolean;
}>;
export function RegisterScreen({
  navigate,
  register,
  dashboardDestination = true,
}: RegisterScreenProps) {
  const button = useRef<HTMLButtonElement>(null);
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
  } = useRegisterForm(register, () =>
    celebrate(
      button.current?.getBoundingClientRect(),
      () => navigate('/home', true),
      dashboardDestination,
    ),
  );
  const { username, email, password, confirmation } = values;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (ready) void submit();
  }

  return (
    <AuthCard subtitle="Unite a la comunidad de Discordia" title="Crear cuenta">
      <form noValidate onSubmit={handleSubmit}>
        <AuthField
          disabled={busy || complete}
          autoComplete="username"
          error={errors.username}
          label="Nombre de usuario"
          name="username"
          onChange={(value) => setField('username', value)}
          value={username}
        />
        <AuthField
          disabled={busy || complete}
          autoComplete="email"
          error={errors.email}
          label="Correo electrónico"
          name="email"
          onChange={(value) => setField('email', value)}
          type="email"
          value={email}
        />
        <AuthField
          disabled={busy || complete}
          autoComplete="new-password"
          error={errors.password}
          label="Contraseña"
          name="password"
          onChange={(value) => setField('password', value)}
          type="password"
          value={password}
        />
        <AuthField
          disabled={busy || complete}
          autoComplete="new-password"
          error={errors.confirmation}
          label="Confirmar contraseña"
          name="confirmation"
          onChange={(value) => setField('confirmation', value)}
          type="password"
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
        />
      </form>
      <p className="auth-card__switch">
        ¿Ya tenés cuenta?{' '}
        <button
          className="text-link"
          disabled={busy || complete}
          onClick={() => navigate('/login')}
          type="button"
        >
          Iniciá sesión
        </button>
      </p>
    </AuthCard>
  );
}
