import type { FormEvent } from 'react';
import { AuthCard } from './components/AuthCard';
import { AuthField } from './components/AuthField';
import { StatusMessage, SubmitButton } from './components/AuthFeedback';
import type { AuthRoute } from './routing';
import { useRegisterForm, type RegisterHandler } from '@discordia/shared';
type RegisterScreenProps = Readonly<{
  navigate: (route: AuthRoute, replace?: boolean) => void;
  register: RegisterHandler;
}>;
export function RegisterScreen({ navigate, register }: RegisterScreenProps) {
  const { values, setField, errors, formError, busy, submit } = useRegisterForm(
    register,
    () => navigate('/home', true),
  );
  const { username, email, password, confirmation } = values;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit();
  }

  return (
    <AuthCard subtitle="Unite a la comunidad de Discordia" title="Crear cuenta">
      <form noValidate onSubmit={handleSubmit}>
        <AuthField
          autoComplete="username"
          error={errors.username}
          label="Nombre de usuario"
          name="username"
          onChange={(value) => setField('username', value)}
          value={username}
        />
        <AuthField
          autoComplete="email"
          error={errors.email}
          label="Correo electrónico"
          name="email"
          onChange={(value) => setField('email', value)}
          type="email"
          value={email}
        />
        <AuthField
          autoComplete="new-password"
          error={errors.password}
          label="Contraseña"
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
        <SubmitButton busy={busy} busyLabel="Creando cuenta…">
          Crear cuenta
        </SubmitButton>
      </form>
      <p className="auth-card__switch">
        ¿Ya tenés cuenta?{' '}
        <button
          className="text-link"
          onClick={() => navigate('/login')}
          type="button"
        >
          Iniciá sesión
        </button>
      </p>
    </AuthCard>
  );
}
