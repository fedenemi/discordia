import {
  useGoogleLogin,
  useLoginForm,
  type GoogleLoginHandler,
  type LoginHandler,
} from '@discordia/shared';
import { AnimatePresence, motion } from 'motion/react';
import { useState, type FormEvent, type ReactNode } from 'react';

import { riseIn } from '../../design/motion';
import { Button, Field } from '../../design/primitives';
import type { AuthView } from './AuthScreen';

type LoginForm = ReturnType<typeof useLoginForm>;
type Factor = NonNullable<LoginForm['twoFactor']>;
type Google = ReturnType<typeof useGoogleLogin>;

function Step({ children }: { children: ReactNode }) {
  return (
    <motion.div
      className="auth__fields"
      variants={riseIn}
      initial="hidden"
      animate="visible"
      exit="exit"
    >
      {children}
    </motion.div>
  );
}

export function LinkButton(props: { onClick: () => void; children: string }) {
  return (
    <button type="button" className="auth__link" onClick={props.onClick}>
      {props.children}
    </button>
  );
}

type PasswordStepProps = {
  form: LoginForm;
  google?: Google;
  onNavigate: (view: AuthView) => void;
};

function PasswordStep({ form, google, onNavigate }: PasswordStepProps) {
  return (
    <Step>
      <Field
        label="Correo electrónico"
        type="email"
        autoComplete="email"
        value={form.values.email}
        onChange={(event) => form.setField('email', event.target.value)}
        error={form.errors.email}
        autoFocus
      />
      <Field
        label="Contraseña"
        type="password"
        autoComplete="current-password"
        value={form.values.password}
        onChange={(event) => form.setField('password', event.target.value)}
        error={form.errors.password}
      />
      <Button type="submit" busy={form.busy}>
        Iniciar sesión
      </Button>
      {google ? (
        <Button
          type="button"
          variant="ghost"
          busy={google.busy}
          onClick={() => void google.submit()}
        >
          Continuar con Google
        </Button>
      ) : null}
      <div className="auth__links">
        <LinkButton onClick={() => onNavigate('recovery')}>
          Olvidé mi contraseña
        </LinkButton>
        <LinkButton onClick={() => onNavigate('register')}>
          Crear una cuenta
        </LinkButton>
      </div>
    </Step>
  );
}

/** A used recovery code is spent; the user must see that before continuing. */
function RecoveryAdvice({ factor }: { factor: Factor }) {
  return (
    <Step>
      <p role="status">
        Usaste un código de recuperación. Ese código ya no sirve: guardá los
        restantes en un lugar seguro.
      </p>
      <Button type="button" onClick={factor.continueAfterRecovery}>
        Continuar
      </Button>
    </Step>
  );
}

function FactorStep({ factor }: { factor: Factor }) {
  const totp = factor.method === 'totp';
  return (
    <Step>
      <Field
        label={totp ? 'Código de 6 dígitos' : 'Código de recuperación'}
        value={factor.code}
        onChange={(event) => factor.setCode(event.target.value)}
        error={factor.error}
        inputMode={totp ? 'numeric' : 'text'}
        autoComplete="one-time-code"
        autoFocus
      />
      <Button type="submit" busy={factor.busy}>
        Verificar
      </Button>
      <div className="auth__links">
        <LinkButton
          onClick={() => factor.setMethod(totp ? 'recovery' : 'totp')}
        >
          {totp
            ? 'Usar un código de recuperación'
            : 'Usar la app de autenticación'}
        </LinkButton>
        <LinkButton onClick={() => factor.cancel()}>Volver</LinkButton>
      </div>
    </Step>
  );
}

/**
 * First Google sign-in for an existing password account: Users requires the
 * Discordia password once before linking the two identities.
 */
function LinkStep({
  google,
  password,
  onPassword,
  onCancel,
}: {
  google: Google;
  password: string;
  onPassword: (value: string) => void;
  onCancel: () => void;
}) {
  return (
    <Step>
      <Field
        label="Contraseña de Discordia"
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={(event) => onPassword(event.target.value)}
        autoFocus
      />
      <Button type="submit" busy={google.busy} disabled={!password}>
        Vincular y entrar
      </Button>
      <div className="auth__links">
        <button type="button" className="auth__link" onClick={onCancel}>
          Volver
        </button>
      </div>
    </Step>
  );
}

type LoginViewProps = {
  login: LoginHandler;
  googleLogin?: GoogleLoginHandler;
  notice?: string;
  onNavigate: (view: AuthView) => void;
};

/**
 * Password sign-in with its second-factor step and the optional Google path.
 * The steps are keyed so each one animates out before the next animates in.
 */
export function LoginView({
  login,
  googleLogin,
  notice,
  onNavigate,
}: LoginViewProps) {
  const form = useLoginForm(login, () => undefined);
  const google = useGoogleLogin(googleLogin, () => undefined);
  const [linkPassword, setLinkPassword] = useState('');
  const factor = form.twoFactor;
  const message = form.formError || google.error || notice;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (factor) {
      void factor.submit();
      return;
    }
    if (google.linkRequired) {
      if (linkPassword) void google.submit(linkPassword);
      return;
    }
    void form.submit();
  }

  function step() {
    if (factor?.recoveryAdvice) {
      return <RecoveryAdvice key="advice" factor={factor} />;
    }
    if (factor) return <FactorStep key="factor" factor={factor} />;
    if (google.linkRequired) {
      return (
        <LinkStep
          key="link"
          google={google}
          password={linkPassword}
          onPassword={setLinkPassword}
          onCancel={() => {
            setLinkPassword('');
            google.cancel();
          }}
        />
      );
    }
    return (
      <PasswordStep
        key="password"
        form={form}
        google={googleLogin ? google : undefined}
        onNavigate={onNavigate}
      />
    );
  }

  return (
    <form onSubmit={submit} noValidate>
      <AnimatePresence mode="wait" initial={false}>
        {step()}
      </AnimatePresence>
      {message ? (
        <p className="auth__error" role="alert">
          {message}
        </p>
      ) : null}
    </form>
  );
}
