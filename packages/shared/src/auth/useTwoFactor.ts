import { useCallback, useEffect, useRef, useState } from 'react';

import {
  TwoFactorError,
  validateCurrentPassword,
  validateTotpCode,
  type TotpEnrollment,
  type TwoFactorAdapter,
  type TwoFactorState,
} from './twoFactor';

type LoadState =
  | Readonly<{ status: 'loading' }>
  | Readonly<{ status: 'error'; message: string }>
  | Readonly<{ status: 'ready'; value: TwoFactorState }>;

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof TwoFactorError ? error.message : fallback;
}

/**
 * Own one account's ephemeral 2FA management flow. Provisioning material and
 * recovery codes exist only in this mounted hook and are discarded on cancel,
 * acknowledgement, account replacement, or unmount. Reads remain authoritative;
 * uncertain mutations never flip the visible enabled state.
 */
export function useTwoFactorManagement(
  adapter: TwoFactorAdapter | undefined,
  sessionKey: string | undefined,
) {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [enrollment, setEnrollment] = useState<TotpEnrollment>();
  const [recoveryCodes, setRecoveryCodes] = useState<readonly string[]>();
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState(false);
  const mutationPending = useRef(false);
  const generation = useRef(0);

  const load = useCallback(async () => {
    const current = ++generation.current;
    setEnrollment(undefined);
    setRecoveryCodes(undefined);
    setActionError('');
    if (!adapter || !sessionKey) {
      setState({
        status: 'error',
        message: 'La administración de 2FA no está disponible en este entorno.',
      });
      return;
    }
    setState({ status: 'loading' });
    try {
      const value = await adapter.read();
      if (current === generation.current) setState({ status: 'ready', value });
    } catch (error) {
      if (current === generation.current) {
        setState({
          status: 'error',
          message: errorMessage(
            error,
            'No pudimos consultar el estado de 2FA.',
          ),
        });
      }
    }
  }, [adapter, sessionKey]);

  useEffect(() => {
    void load();
    return () => {
      generation.current += 1;
      mutationPending.current = false;
    };
  }, [load]);

  async function runMutation(
    operation: (isCurrent: () => boolean) => Promise<void>,
  ): Promise<void> {
    if (mutationPending.current) return;
    const current = generation.current;
    const isCurrent = () => current === generation.current;
    mutationPending.current = true;
    setBusy(true);
    setActionError('');
    try {
      await operation(isCurrent);
    } finally {
      if (isCurrent()) {
        mutationPending.current = false;
        setBusy(false);
      }
    }
  }

  async function start(): Promise<void> {
    if (!adapter) return;
    await runMutation(async (isCurrent) => {
      try {
        const started = await adapter.start();
        if (!isCurrent()) return;
        setEnrollment(started);
        setRecoveryCodes(undefined);
      } catch (error) {
        if (!isCurrent()) return;
        setActionError(
          errorMessage(error, 'No pudimos iniciar la configuración de 2FA.'),
        );
      }
    });
  }

  async function confirm(code: string): Promise<void> {
    if (!adapter) return;
    const validation = validateTotpCode(code);
    if (validation) {
      setActionError(validation);
      return;
    }
    await runMutation(async (isCurrent) => {
      try {
        const confirmed = await adapter.confirm(code);
        if (!isCurrent()) return;
        setEnrollment(undefined);
        setRecoveryCodes(confirmed.recoveryCodes);
        setState({
          status: 'ready',
          value: { enabled: true, confirmedAt: confirmed.confirmedAt },
        });
      } catch (error) {
        if (!isCurrent()) return;
        setActionError(
          errorMessage(error, 'No pudimos confirmar la configuración de 2FA.'),
        );
        if (
          error instanceof TwoFactorError &&
          error.code === 'setup_unavailable'
        ) {
          setEnrollment(undefined);
        }
      }
    });
  }

  async function disable(password: string): Promise<void> {
    if (!adapter) return;
    const validation = validateCurrentPassword(password);
    if (validation) {
      setActionError(validation);
      return;
    }
    await runMutation(async (isCurrent) => {
      try {
        await adapter.disable(password);
        if (!isCurrent()) return;
        setEnrollment(undefined);
        setRecoveryCodes(undefined);
        setState({ status: 'ready', value: { enabled: false } });
      } catch (error) {
        if (!isCurrent()) return;
        setActionError(
          errorMessage(error, 'No pudimos desactivar la autenticación 2FA.'),
        );
      }
    });
  }

  return {
    state,
    enrollment,
    recoveryCodes,
    actionError,
    busy,
    retry: load,
    start,
    confirm,
    disable,
    cancelSetup() {
      if (busy) return;
      setEnrollment(undefined);
      setActionError('');
    },
    acknowledgeRecoveryCodes() {
      setRecoveryCodes(undefined);
      setActionError('');
    },
  };
}
