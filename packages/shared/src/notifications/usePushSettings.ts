import { useEffect, useRef, useState } from 'react';
import { useAuthSession } from '../auth/hooks';
import {
  PushNotificationsError,
  type PushNotificationsAdapter,
} from './pushNotifications';

export type PushSettingsStatus = 'hidden' | 'loading' | 'ready' | 'error';
export type PushSettingsModel = Readonly<{
  status: PushSettingsStatus;
  enabled: boolean;
  pending: boolean;
  error: string;
  setEnabled(enabled: boolean): void;
  retry(): void;
}>;

type State = Readonly<{
  key: string;
  status: PushSettingsStatus;
  enabled: boolean;
  pending: boolean;
  error: string;
}>;

const READ_ERROR = 'No pudimos cargar las notificaciones push.';
const WRITE_ERROR = 'No pudimos guardar el cambio. Volvé a intentarlo.';

function unavailable(error: unknown) {
  return (
    error instanceof PushNotificationsError && error.code === 'unavailable'
  );
}

/**
 * Bind the account-wide "Notificaciones push" switch to Notifications' `push_enabled`.
 *
 * Without an adapter (no platform push configuration) or after a `404` (push disabled in the
 * deployment) the model is `hidden`, so platforms render nothing. Each read and write belongs
 * to one immutable login; a login change aborts it, and the adapter fences late responses.
 * A failed write may still have committed, so the hook rereads the stored value before
 * showing the error instead of trusting either the old or the requested value. The switch
 * never touches in-app unread, mention or mute state. Pass a stable adapter instance.
 */
export function usePushSettings(
  adapter: PushNotificationsAdapter | undefined,
): PushSettingsModel {
  const { session } = useAuthSession();
  const key =
    adapter && session
      ? `${session.identity.userId}:${session.identity.sessionId}`
      : '';
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<State>(() => initial(''));
  const write = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    if (!adapter || !key) return;
    const controller = new AbortController();
    setState({ ...initial(key), status: 'loading' });
    adapter.readSettings(controller.signal).then(
      (settings) => {
        if (controller.signal.aborted) return;
        setState({
          ...initial(key),
          status: 'ready',
          enabled: settings.pushEnabled,
        });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setState(
          unavailable(error)
            ? initial(key)
            : { ...initial(key), status: 'error', error: READ_ERROR },
        );
      },
    );
    return () => {
      controller.abort();
      write.current?.abort();
      write.current = undefined;
    };
  }, [adapter, key, attempt]);
  const current: State =
    state.key === key
      ? state
      : { ...initial(key), status: key ? 'loading' : 'hidden' };

  function setEnabled(enabled: boolean) {
    if (!adapter || current.status !== 'ready' || write.current) return;
    const controller = new AbortController();
    write.current = controller;
    const settle = (patch: Partial<State>) => {
      if (controller.signal.aborted) return;
      write.current = undefined;
      setState((previous) => ({ ...previous, ...patch, pending: false }));
    };
    setState((previous) => ({ ...previous, pending: true, error: '' }));
    adapter.writeSettings(enabled, controller.signal).then(
      (settings) => settle({ enabled: settings.pushEnabled }),
      (error: unknown) => {
        if (unavailable(error)) return settle(initial(key));
        adapter.readSettings(controller.signal).then(
          (settings) =>
            settle({ enabled: settings.pushEnabled, error: WRITE_ERROR }),
          () => settle({ error: WRITE_ERROR }),
        );
      },
    );
  }

  return {
    status: current.status,
    enabled: current.enabled,
    pending: current.pending,
    error: current.error,
    setEnabled,
    retry: () => {
      if (current.status === 'error') setAttempt((value) => value + 1);
    },
  };
}

function initial(key: string): State {
  return { key, status: 'hidden', enabled: true, pending: false, error: '' };
}
