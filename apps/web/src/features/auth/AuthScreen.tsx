// apps/web/src/features/auth/AuthScreen.tsx

import type { FormEvent } from 'react';
import { AuthCard } from './components/AuthCard';
import { AuthField } from './components/AuthField';
import { StatusMessage, SubmitButton } from './components/AuthFeedback';
import type { AuthRoute } from './routing';
import { useLoginForm, type LoginHandler } from '@discordia/shared';
type AuthScreenProps = Readonly<{
  login: LoginHandler;
  navigate: (route: AuthRoute, replace?: boolean) => void;
}>;
export function AuthScreen({ login, navigate }: AuthScreenProps) {
  const { values, setField, errors, formError, busy, submit } = useLoginForm(
    login,
    () => navigate('/home', true),
  );
  const { email, password } = values;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit();
  }

  return (
    <AuthCard subtitle="¡Qué bueno verte de nuevo!" title="DISCORDIA">
      <form noValidate onSubmit={handleSubmit}>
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
          autoComplete="current-password"
          error={errors.password}
          label="Contraseña"
          name="password"
          onChange={(value) => setField('password', value)}
          type="password"
          value={password}
        />
        <button
          className="text-link text-link--start"
          onClick={() => navigate('/recover')}
          type="button"
        >
          ¿Olvidé mi contraseña?
        </button>
        <StatusMessage>{formError}</StatusMessage>
        <SubmitButton busy={busy} busyLabel="Ingresando…">
          Iniciar sesión
        </SubmitButton>
      </form>
      <p className="auth-card__switch">
        ¿Necesitás una cuenta?{' '}
        <button
          className="text-link"
          onClick={() => navigate('/register')}
          type="button"
        >
          Registrarse
        </button>
      </p>
    </AuthCard>
  );
}
