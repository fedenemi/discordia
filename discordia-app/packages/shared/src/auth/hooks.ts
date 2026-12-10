import { useRef, useState, useSyncExternalStore } from 'react';

import { AuthError } from './authError';
import {
  clearActiveSession,
  getSessionState,
  setAuthenticatedUser,
  subscribeToSession,
} from './activeSession';
import type {
  LoginHandler,
  PasswordRecoveryAdapter,
  RecoveryCredentials,
  RegisterHandler,
  TwoFactorLoginChallenge,
  TwoFactorMethod,
} from './types';
import {
  validateEmail,
  validatePasswordConfirmation,
  validateRequiredPassword,
  validateSecurePassword,
  validateUsername,
} from './validation';
import {
  TwoFactorError,
  validateRecoveryCode,
  validateTotpCode,
} from './twoFactor';
import { isTwoFactorLoginChallenge } from './types';

type Errors<T> = Partial<Record<keyof T, string | undefined>>;

function useAuthForm<T extends Record<string, string>>(
  initialValues: T,
  validate: (values: T) => Errors<T>,
  execute: (values: T) => Promise<void>,
  fallbackError: string,
  requireChangeAfterFailure = false,
) {
  const [values, setValues] = useState(initialValues);
  const [errors, setErrors] = useState<Errors<T>>({});
  const [formError, setFormError] = useState('');
  const [formErrorCode, setFormErrorCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [complete, setComplete] = useState(false);
  const submitting = useRef(false);
  const revision = useRef(0);
  const failedRevision = useRef<number | undefined>(undefined);

  function setField<K extends keyof T>(field: K, value: T[K]) {
    if (requireChangeAfterFailure && (submitting.current || complete)) return;
    if (values[field] === value) return;
    revision.current += 1;
    setValues((current) => ({ ...current, [field]: value }));
  }

  async function submit(): Promise<void> {
    if (
      submitting.current ||
      (requireChangeAfterFailure &&
        (complete || failedRevision.current === revision.current))
    )
      return;
    const nextErrors = validate(values);
    setErrors(nextErrors);
    setFormError('');
    setFormErrorCode('');
    if (Object.values(nextErrors).some(Boolean)) return;

    submitting.current = true;
    setBusy(true);
    try {
      await execute(values);
      setComplete(true);
    } catch (error) {
      failedRevision.current = revision.current;
      setFormError(error instanceof AuthError ? error.message : fallbackError);
      setFormErrorCode(error instanceof AuthError ? error.code : '');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return {
    values,
    setField,
    errors,
    formError,
    formErrorCode,
    busy,
    complete,
    retryBlocked:
      requireChangeAfterFailure && failedRevision.current === revision.current,
    submit,
  };
}

export function useLoginForm(login: LoginHandler, onSuccess: () => void) {
  const [values, setValues] = useState({ email: '', password: '' });
  const [errors, setErrors] = useState<Errors<typeof values>>({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [challenge, setChallenge] = useState<TwoFactorLoginChallenge>();
  const [factorMethod, setFactorMethodState] =
    useState<TwoFactorMethod>('totp');
  const [factorCode, setFactorCode] = useState('');
  const [factorError, setFactorError] = useState('');
  const [recoveryAdvice, setRecoveryAdvice] = useState(false);
  const submitting = useRef(false);

  function setField<K extends keyof typeof values>(
    field: K,
    value: (typeof values)[K],
  ) {
    if (submitting.current || challenge) return;
    setValues((current) => ({ ...current, [field]: value }));
  }

  async function submit(): Promise<void> {
    if (submitting.current || challenge) return;
    const nextErrors = {
      email: validateEmail(values.email),
      password: validateRequiredPassword(values.password),
    };
    setErrors(nextErrors);
    setFormError('');
    if (Object.values(nextErrors).some(Boolean)) return;

    submitting.current = true;
    setBusy(true);
    try {
      const result = await login(values);
      if (isTwoFactorLoginChallenge(result)) {
        setChallenge(result);
        setValues((current) => ({ ...current, password: '' }));
        setFactorMethodState('totp');
        setFactorCode('');
        setFactorError('');
        return;
      }
      setAuthenticatedUser(result);
      onSuccess();
    } catch (error) {
      setFormError(
        error instanceof AuthError
          ? error.message
          : 'No pudimos iniciar sesión. Intentá nuevamente.',
      );
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  function discardChallenge(message = '') {
    if (submitting.current) return;
    setChallenge(undefined);
    setFactorCode('');
    setFactorError('');
    setRecoveryAdvice(false);
    setFormError(message);
  }

  async function submitTwoFactor(): Promise<void> {
    if (submitting.current || !challenge || recoveryAdvice) return;
    const validation =
      factorMethod === 'totp'
        ? validateTotpCode(factorCode)
        : validateRecoveryCode(factorCode);
    setFactorError(validation ?? '');
    if (validation) return;

    submitting.current = true;
    setBusy(true);
    try {
      const user = await challenge.complete({
        method: factorMethod,
        code: factorCode,
      });
      setAuthenticatedUser(user);
      setChallenge(undefined);
      setFactorCode('');
      if (factorMethod === 'recovery') {
        setRecoveryAdvice(true);
      } else {
        onSuccess();
      }
    } catch (error) {
      const known = error instanceof TwoFactorError ? error : undefined;
      if (
        known &&
        (known.code === 'invalid_code' || known.code === 'invalid_request')
      ) {
        setFactorError(known.message);
      } else {
        setChallenge(undefined);
        setFactorCode('');
        setFormError(
          known?.message ??
            'No pudimos confirmar el acceso. Iniciá sesión nuevamente.',
        );
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return {
    values,
    setField,
    errors,
    formError,
    formErrorCode: '',
    busy,
    complete: false,
    retryBlocked: false,
    submit,
    twoFactor:
      challenge || recoveryAdvice
        ? {
            expiresAt: challenge?.expiresAt,
            method: factorMethod,
            code: factorCode,
            error: factorError,
            recoveryAdvice,
            busy,
            setMethod(method: TwoFactorMethod) {
              if (submitting.current) return;
              setFactorMethodState(method);
              setFactorCode('');
              setFactorError('');
            },
            setCode(code: string) {
              if (!submitting.current) setFactorCode(code);
            },
            submit: submitTwoFactor,
            cancel: discardChallenge,
            continueAfterRecovery() {
              setRecoveryAdvice(false);
              onSuccess();
            },
          }
        : undefined,
  };
}

type RegistrationValues = {
  username: string;
  email: string;
  password: string;
  confirmation: string;
};

function registrationErrors({
  username,
  email,
  password,
  confirmation,
}: RegistrationValues) {
  return {
    username: validateUsername(username),
    email: validateEmail(email),
    password: validateSecurePassword(password),
    confirmation: validatePasswordConfirmation(password, confirmation),
  };
}

/**
 * Share registration admission with both presentations. A failed request is never
 * repeated by Enter, double press or an unchanged form. Editing releases that
 * local lock; transport still owns exact-504 uncertain-registration recovery.
 * Progress is decorative and uses the existing validators as the ready authority.
 */
export function useRegisterForm(
  register: RegisterHandler,
  onSuccess: () => void,
) {
  const form = useAuthForm(
    { username: '', email: '', password: '', confirmation: '' },
    registrationErrors,
    async ({ username, email, password }) => {
      setAuthenticatedUser(await register({ username, email, password }));
      onSuccess();
    },
    'No pudimos crear la cuenta. Intentá nuevamente.',
    true,
  );
  const validation = registrationErrors(form.values);
  const ready = !Object.values(validation).some(Boolean);
  const fields = Object.keys(form.values) as (keyof RegistrationValues)[];
  const progress =
    fields.reduce(
      (total, field) =>
        total +
        (validation[field]
          ? Math.min(0.9, form.values[field].trim().length / 12)
          : 1),
      0,
    ) / fields.length;
  const errors = Object.fromEntries(
    fields.map((field) => [
      field,
      form.values[field] ? validation[field] : form.errors[field],
    ]),
  );
  return { ...form, errors, ready, progress };
}

export function useRecoveryForm(adapter: PasswordRecoveryAdapter) {
  return useAuthForm(
    { email: '' },
    ({ email }) => ({ email: validateEmail(email) }),
    ({ email }) => adapter.requestPasswordRecovery(email),
    'No pudimos enviar el enlace. Intentá nuevamente.',
  );
}

export function useResetPasswordForm(
  adapter: PasswordRecoveryAdapter,
  credentials: RecoveryCredentials,
) {
  return useAuthForm(
    { password: '', confirmation: '' },
    ({ password, confirmation }) => ({
      password: validateSecurePassword(password),
      confirmation: validatePasswordConfirmation(password, confirmation),
    }),
    ({ password, confirmation }) =>
      adapter.resetPassword({
        ...credentials,
        newPassword: password,
        newPasswordConfirmation: confirmation,
      }),
    'No pudimos actualizar la contraseña. Intentá nuevamente.',
  );
}

export function useAuthSession() {
  const state = useSyncExternalStore(
    subscribeToSession,
    getSessionState,
    getSessionState,
  );
  return { ...state, logOut: clearActiveSession };
}
