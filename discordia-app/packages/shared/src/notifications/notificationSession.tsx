import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PropsWithChildren,
} from 'react';
import type {
  NotificationSessionProps,
  NotificationSessionState,
} from './notificationSession.types';
import type { SessionView } from './notificationSession.internal';
import {
  initialNotificationSessionView,
  NotificationCoordinator,
} from './notificationSessionCoordinator';
import {
  isServerRetired,
  serverSessionKey,
  subscribeToServerRetirement,
  terminalServerIds,
} from '../servers/serverRetirement';
import { useActionToasts } from '../feedback/actionToasts';
import { subscribeToSession } from '../auth/activeSession';

const NotificationSessionContext = createContext<
  NotificationSessionState | undefined
>(undefined);

export function NotificationSessionProvider(
  props: NotificationSessionProps & PropsWithChildren,
) {
  const { adapter, liveAdapter } = props;
  const onActivity = useNotificationActivityNotice(props.canAlert);
  const [view, setView] = useState<SessionView>(initialNotificationSessionView);
  const key = useSyncExternalStore(
    subscribeToSession,
    serverSessionKey,
    () => null,
  );
  const coordinator = useMemo(
    () =>
      new NotificationCoordinator(adapter, liveAdapter, setView, onActivity),
    [adapter, liveAdapter, onActivity],
  );
  useEffect(() => {
    coordinator.mount();
    return () => coordinator.unmount();
  }, [coordinator]);
  useEffect(() => {
    const retire = () => coordinator.remove([...terminalServerIds()]);
    retire();
    return subscribeToServerRetirement(retire);
  }, [coordinator]);
  const value = useMemo<NotificationSessionState>(
    () => ({
      ...view,
      muteAdapter: adapter,
      retainScopes: (ids) => {
        if (key === serverSessionKey())
          coordinator.retain(ids.filter((id) => !isServerRetired(id)));
      },
      removeScopes: coordinator.remove,
      invalidate: coordinator.invalidate,
      retry: coordinator.retryNow,
      markAll: coordinator.markAllNow,
      suspend: coordinator.suspendNow,
      resume: coordinator.resumeNow,
      focus: coordinator.focusNow,
    }),
    [view, coordinator, key, adapter],
  );
  return (
    <NotificationSessionContext.Provider value={value}>
      {props.children}
    </NotificationSessionContext.Provider>
  );
}

/** Check current platform visibility at delivery time. Updating a parent's visibility callback
 * must not retire the live connection or its activity baselines, so the delivery callback stays
 * stable while the committed visibility predicate changes independently.
 */
function useNotificationActivityNotice(
  canAlert: NotificationSessionProps['canAlert'],
) {
  const publish = useActionToasts()?.publish;
  const visibility = useRef(canAlert);
  useEffect(() => {
    visibility.current = canAlert;
  }, [canAlert]);
  return useCallback(
    (kind: 'activity' | 'mention') => {
      if (visibility.current && !visibility.current()) return;
      publish?.(
        kind === 'mention'
          ? 'Te mencionaron'
          : 'Tenés mensajes nuevos en tus canales.',
        'success',
        kind === 'mention' ? 'notification-mention' : 'notification-activity',
      );
    },
    [publish],
  );
}

export function useNotificationSession(): NotificationSessionState {
  const value = useContext(NotificationSessionContext);
  if (!value) throw new Error('NotificationSessionProvider is required');
  return value;
}

export function useOptionalNotificationSession() {
  return useContext(NotificationSessionContext);
}
