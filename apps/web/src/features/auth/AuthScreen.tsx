import type { FormEvent } from 'react';
import { AuthCard } from './components/AuthCard';
import { AuthField } from './components/AuthField';
import { StatusMessage, SubmitButton } from './components/AuthFeedback';
import type { AuthRoute } from './routing';
import {
  useLoginForm,
  useGoogleLogin,
  type GoogleLoginHandler,
  type LoginHandler,
} from '@discordia/shared';
type AuthScreenProps = Readonly<{
  login: LoginHandler;
  googleLogin?: GoogleLoginHandler;
  navigate: (route: AuthRoute, replace?: boolean) => void;
}>;
type PasswordFormState = ReturnType<typeof useLoginForm>;

function PasswordForm({
  form,
  blocked,
  navigate,
}: {
  form: PasswordFormState;
  blocked: boolean;
  navigate: AuthScreenProps['navigate'];
}) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!blocked) void form.submit();
  }
  return (
    <form noValidate onSubmit={submit}>
      <AuthField
        autoComplete="email"
        error={form.errors.email}
        label="Correo electrónico"
        name="email"
        type="email"
        value={form.values.email}
        onChange={(value) => form.setField('email', value)}
      />
      <AuthField
        autoComplete="current-password"
        error={form.errors.password}
        label="Contraseña"
        name="password"
        type="password"
        value={form.values.password}
        onChange={(value) => form.setField('password', value)}
      />
      <button
        className="text-link text-link--start"
        onClick={() => navigate('/recover')}
        type="button"
      >
        ¿Olvidé mi contraseña?
      </button>
      <StatusMessage>{form.formError}</StatusMessage>
      <SubmitButton busy={form.busy || blocked} busyLabel="Ingresando…">
        Iniciar sesión
      </SubmitButton>
    </form>
  );
}

function GoogleAction({
  google,
  password,
  blocked,
}: {
  google: ReturnType<typeof useGoogleLogin>;
  password: string;
  blocked: boolean;
}) {
  return (
    <>
      <StatusMessage>{google.error}</StatusMessage>
      <button
        className="primary-button"
        type="button"
        disabled={blocked || google.busy}
        onClick={() =>
          void google.submit(google.linkRequired ? password : undefined)
        }
      >
        {google.busy
          ? 'Conectando…'
          : google.linkRequired
            ? 'Confirmar vínculo con mi contraseña'
            : 'Continuar con Google'}
      </button>
    </>
  );
}

export function AuthScreen({ login, googleLogin, navigate }: AuthScreenProps) {
  const form = useLoginForm(login, () => navigate('/home', true));
  const google = useGoogleLogin(googleLogin, () => navigate('/home', true));
  return (
    <AuthCard subtitle="¡Qué bueno verte de nuevo!" title="Tu gente te espera.">
      <PasswordForm form={form} blocked={google.busy} navigate={navigate} />
      {googleLogin && (
        <GoogleAction
          google={google}
          password={form.values.password}
          blocked={form.busy}
        />
      )}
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
