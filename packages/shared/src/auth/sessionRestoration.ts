import { useEffect, useRef, useState } from 'react';

import { GatewaySessionError } from './gatewaySessionClient';

type RestorationAttempt = {
  attempt: number;
  restore: () => Promise<unknown>;
  result: Promise<unknown>;
};

/**
 * Only a rejected credential justifies forgetting a saved session at startup.
 * Network, service, response and storage failures leave validity unknown; they
 * must keep protected screens closed without destroying the proof needed to retry.
 */
export function isInvalidStoredSession(error: unknown): boolean {
  return (
    error instanceof GatewaySessionError &&
    (error.code === 'invalid_credentials' || error.code === 'invalid_request')
  );
}

/**
 * Hold platform routes behind one startup attempt, including StrictMode's effect
 * replay. Refresh rotates a one-use credential, so replay must observe the same
 * promise instead of issuing another request. Only an explicit retry starts a
 * new attempt after failure; unmounted observers cannot publish its result.
 * This coordinates one mounted root, not separate tabs or application processes.
 * The platform must supply a stable restore function that rejects on uncertainty.
 */
export function useSessionRestoration(restore: () => Promise<unknown>) {
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<'restoring' | 'ready' | 'unavailable'>(
    'restoring',
  );
  const pending = useRef<RestorationAttempt | undefined>(undefined);

  useEffect(() => {
    let mounted = true;
    if (
      pending.current?.attempt !== attempt ||
      pending.current.restore !== restore
    ) {
      pending.current = {
        attempt,
        restore,
        result: Promise.resolve().then(restore),
      };
    }
    void pending.current.result.then(
      () => {
        if (mounted) setStatus('ready');
      },
      () => {
        if (mounted) setStatus('unavailable');
      },
    );
    return () => {
      mounted = false;
    };
  }, [attempt, restore]);

  function retry() {
    if (status !== 'unavailable') return;
    setStatus('restoring');
    setAttempt((current) => current + 1);
  }

  return { status, retry };
}
