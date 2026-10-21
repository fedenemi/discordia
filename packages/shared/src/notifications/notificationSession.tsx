import {
  createContext,
  useContext,
  useEffect,
  useMemo,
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
import { subscribeToSession } from '../auth/activeSession';

const NotificationSessionContext = createContext<
  NotificationSessionState | undefined
>(undefined);

export function NotificationSessionProvider(
  props: NotificationSessionProps & PropsWithChildren,
) {
  const [view, setView] = useState<SessionView>(initialNotificationSessionView);
  const key = useSyncExternalStore(
    subscribeToSession,
    serverSessionKey,
    () => null,
  );
  const coordinator = useMemo(
    () =>
      new NotificationCoordinator(props.adapter, props.liveAdapter, setView),
    [props.adapter, props.liveAdapter],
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
    [view, coordinator, key],
  );
  return (
    <NotificationSessionContext.Provider value={value}>
      {props.children}
    </NotificationSessionContext.Provider>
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
