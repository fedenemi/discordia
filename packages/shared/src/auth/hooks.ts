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
} from './types';
import {
  validateEmail,
  validatePasswordConfirmation,
  validateRequiredPassword,
  validateSecurePassword,
  validateUsername,
} from './validation';

type Errors<T> = Partial<Record<keyof T, string | undefined>>;

function useAuthForm<T extends Record<string, string>>(
  initialValues: T,
  validate: (values: T) => Errors<T>,
  execute: (values: T) => Promise<void>,
  fallbackError: string,
) {
  const [values, setValues] = useState(initialValues);
  const [errors, setErrors] = useState<Errors<T>>({});
  const [formError, setFormError] = useState('');
  const [formErrorCode, setFormErrorCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [complete, setComplete] = useState(false);
  const submitting = useRef(false);

  function setField<K extends keyof T>(field: K, value: T[K]) {
    setValues((current) => ({ ...current, [field]: value }));
  }

  async function submit(): Promise<void> {
    if (submitting.current) return;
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
    submit,
  };
}

export function useLoginForm(
  login: LoginHandler,
  onSuccess: () => void,
  initialValues = {
    email: 'alex.gamer@gmail.com',
    password: 'Discordia1',
  },
) {
  return useAuthForm(
    initialValues,
    ({ email, password }) => ({
      email: validateEmail(email),
      password: validateRequiredPassword(password),
    }),
    async (values) => {
      setAuthenticatedUser(await login(values));
      onSuccess();
    },
    'No pudimos iniciar sesión. Intentá nuevamente.',
  );
}

export function useRegisterForm(
  register: RegisterHandler,
  onSuccess: () => void,
) {
  return useAuthForm(
    { username: '', email: '', password: '', confirmation: '' },
    ({ username, email, password, confirmation }) => ({
      username: validateUsername(username),
      email: validateEmail(email),
      password: validateSecurePassword(password),
      confirmation: validatePasswordConfirmation(password, confirmation),
    }),
    async ({ username, email, password }) => {
      setAuthenticatedUser(await register({ username, email, password }));
      onSuccess();
    },
    'No pudimos crear la cuenta. Intentá nuevamente.',
  );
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
