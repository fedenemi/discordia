import { useRef, useState } from 'react';

import { setAuthenticatedUser } from './activeSession';
import {
  PinAccessError,
  type PinEnrollmentHandler,
  type PinLoginHandler,
  validatePin,
  validatePinConfirmation,
} from './pin';

export function usePinEnrollmentForm(
  enroll: PinEnrollmentHandler,
  onSuccess: () => void,
) {
  const [pin, setPinValue] = useState('');
  const [confirmation, setConfirmationValue] = useState('');
  const [errors, setErrors] = useState<{
    pin?: string;
    confirmation?: string;
  }>({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [complete, setComplete] = useState(false);
  const submitting = useRef(false);

  function setPin(value: string) {
    if (submitting.current || complete) return;
    setPinValue(value);
    setErrors((current) => ({ ...current, pin: undefined }));
    setFormError('');
  }

  function setConfirmation(value: string) {
    if (submitting.current || complete) return;
    setConfirmationValue(value);
    setErrors((current) => ({ ...current, confirmation: undefined }));
    setFormError('');
  }

  async function submit(): Promise<void> {
    if (submitting.current || complete) return;
    const nextErrors = {
      pin: validatePin(pin),
      confirmation: validatePinConfirmation(pin, confirmation),
    };
    setErrors(nextErrors);
    setFormError('');
    if (nextErrors.pin || nextErrors.confirmation) return;

    submitting.current = true;
    setBusy(true);
    try {
      await enroll(pin);
      setPinValue('');
      setConfirmationValue('');
      setComplete(true);
      onSuccess();
    } catch (error) {
      setFormError(
        error instanceof PinAccessError
          ? error.message
          : 'No pudimos configurar el PIN. Intentá nuevamente.',
      );
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return {
    pin,
    confirmation,
    errors,
    formError,
    busy,
    complete,
    setPin,
    setConfirmation,
    submit,
  };
}

export function usePinLoginForm(login: PinLoginHandler, onSuccess: () => void) {
  const [pin, setPinValue] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [formError, setFormError] = useState('');
  const [lockedUntil, setLockedUntil] = useState<string>();
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);

  function setPin(value: string) {
    if (submitting.current || lockedUntil) return;
    setPinValue(value);
    setFieldError('');
    setFormError('');
  }

  async function submit(): Promise<void> {
    if (submitting.current || lockedUntil) return;
    const error = validatePin(pin);
    setFieldError(error ?? '');
    setFormError('');
    if (error) return;

    submitting.current = true;
    setBusy(true);
    try {
      const user = await login(pin);
      setPinValue('');
      setAuthenticatedUser(user);
      onSuccess();
    } catch (cause) {
      setPinValue('');
      if (cause instanceof PinAccessError) {
        setFormError(cause.message);
        if (cause.code === 'pin_temporarily_locked') {
          setLockedUntil(cause.retryAt);
        }
      } else {
        setFormError(
          'No pudimos iniciar sesión con PIN. Usá correo y contraseña.',
        );
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return {
    pin,
    fieldError,
    formError,
    lockedUntil,
    busy,
    setPin,
    submit,
  };
}
