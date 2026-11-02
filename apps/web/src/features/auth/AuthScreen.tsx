import { useEffect, useRef, type FormEvent } from 'react';
import { AuthCard } from './components/AuthCard';
import { AuthField } from './components/AuthField';
import { StatusMessage, SubmitButton } from './components/AuthFeedback';
import type { AuthRoute } from './routing';
import {
  TOTP_CODE_LENGTH,
  useLoginForm,
  useGoogleLogin,
  type GoogleLoginHandler,
  type LoginHandler,
} from '@discordia/shared';
import './two-factor-auth.css';
type AuthScreenProps = Readonly<{
  login: LoginHandler;
  googleLogin?: GoogleLoginHandler;
  navigate: (route: AuthRoute, replace?: boolean) => void;
}>;
type PasswordFormState = ReturnType<typeof useLoginForm>;

function TwoFactorForm({ form }: { form: PasswordFormState }) {
  const flow = form.twoFactor;
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    titleRef.current?.focus();
  }, [flow?.recoveryAdvice]);
  if (!flow) return null;
  if (flow.recoveryAdvice) {
    return (
      <section
        className="two-factor-login"
        aria-labelledby="recovery-used-title"
      >
        <h2 id="recovery-used-title" ref={titleRef} tabIndex={-1}>
          Código de recuperación usado
        </h2>
        <p>
          Ese código ya no sirve. Guardá los restantes y considerá renovar tu
          configuración 2FA desde Seguridad.
        </p>
        <button
          className="primary-button"
          type="button"
          onClick={flow.continueAfterRecovery}
        >
          Continuar
        </button>
      </section>
    );
  }
  const totp = flow.method === 'totp';
  return (
    <form
      aria-labelledby="two-factor-login-title"
      className="two-factor-login"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void flow.submit();
      }}
    >
      <h2 id="two-factor-login-title" ref={titleRef} tabIndex={-1}>
        Verificá tu identidad
      </h2>
      <fieldset className="two-factor-methods" disabled={flow.busy}>
        <legend>Elegí el segundo factor</legend>
        <label>
          <input
            checked={totp}
            name="two-factor-method"
            onChange={() => flow.setMethod('totp')}
            type="radio"
          />
          Código de la app
        </label>
        <label>
          <input
            checked={!totp}
            name="two-factor-method"
            onChange={() => flow.setMethod('recovery')}
            type="radio"
          />
          Código de recuperación
        </label>
      </fieldset>
      <AuthField
        autoComplete={totp ? 'one-time-code' : 'off'}
        disabled={flow.busy}
        error={flow.error}
        inputMode={totp ? 'numeric' : 'text'}
        label={totp ? 'Código de seis dígitos' : 'Código de recuperación'}
        maxLength={totp ? TOTP_CODE_LENGTH : 64}
        name="two-factor-code"
        value={flow.code}
        onChange={flow.setCode}
      />
      <StatusMessage>{form.formError}</StatusMessage>
      <SubmitButton busy={flow.busy} busyLabel="Verificando…">
        Verificar y entrar
      </SubmitButton>
      <button
        className="text-link two-factor-cancel"
        disabled={flow.busy}
        onClick={() => flow.cancel()}
        type="button"
      >
        Volver al ingreso con contraseña
      </button>
    </form>
  );
}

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
      {form.twoFactor ? (
        <TwoFactorForm form={form} />
      ) : (
        <PasswordForm form={form} blocked={google.busy} navigate={navigate} />
      )}
      {googleLogin && !form.twoFactor && (
        <GoogleAction
          google={google}
          password={form.values.password}
          blocked={form.busy}
        />
      )}
      <p className="auth-card__switch" hidden={Boolean(form.twoFactor)}>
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
