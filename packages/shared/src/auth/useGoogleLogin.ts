import { useEffect, useRef, useState } from 'react';
import { setAuthenticatedUser } from './activeSession';
import { GoogleLoginError, type GoogleLoginHandler } from './googleLogin';

function feedback(failure: unknown) {
  const error =
    failure instanceof GoogleLoginError
      ? failure
      : new GoogleLoginError('failed');
  return {
    linkRequired: error.code === 'link_required',
    message: error.code === 'cancelled' ? '' : error.message,
  };
}

/** Cancel view-owned work so a late provider result cannot enter a retired screen. */
export function useGoogleLogin(
  login: GoogleLoginHandler | undefined,
  onSuccess: () => void,
  active = true,
) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [linkRequired, setLinkRequired] = useState(false);
  const inFlight = useRef(false);
  const attempt = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    if (!active) {
      attempt.current?.abort();
      setBusy(false);
    }
    return () => attempt.current?.abort();
  }, [login, active]);

  async function submit(linkPassword?: string) {
    if (!login || !active || inFlight.current) return;
    inFlight.current = true;
    const controller =
      attempt.current && !attempt.current.signal.aborted
        ? attempt.current
        : new AbortController();
    attempt.current = controller;
    setBusy(true);
    setError('');
    try {
      const user = await login({ signal: controller.signal, linkPassword });
      if (controller.signal.aborted || attempt.current !== controller) return;
      setAuthenticatedUser(user);
      onSuccess();
    } catch (failure) {
      if (controller.signal.aborted || attempt.current !== controller) return;
      const result = feedback(failure);
      setLinkRequired(result.linkRequired);
      setError(result.message);
    } finally {
      inFlight.current = false;
      if (!controller.signal.aborted && attempt.current === controller) {
        setBusy(false);
      }
    }
  }
  function cancel() {
    attempt.current?.abort();
    attempt.current = undefined;
    inFlight.current = false;
    setBusy(false);
    setLinkRequired(false);
    setError('');
  }
  return { busy, error, linkRequired, submit, cancel };
}
