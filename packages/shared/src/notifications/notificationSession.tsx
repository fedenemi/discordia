import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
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

const NotificationSessionContext = createContext<
  NotificationSessionState | undefined
>(undefined);

export function NotificationSessionProvider(
  props: NotificationSessionProps & PropsWithChildren,
) {
  const [view, setView] = useState<SessionView>(initialNotificationSessionView);
  const coordinator = useMemo(
    () =>
      new NotificationCoordinator(props.adapter, props.liveAdapter, setView),
    [props.adapter, props.liveAdapter],
  );
  useEffect(() => {
    coordinator.mount();
    return () => coordinator.unmount();
  }, [coordinator]);
  const value = useMemo<NotificationSessionState>(
    () => ({
      ...view,
      retainScopes: coordinator.retain,
      removeScopes: coordinator.remove,
      invalidate: coordinator.invalidate,
      retry: coordinator.retryNow,
      markAll: coordinator.markAllNow,
      suspend: coordinator.suspendNow,
      resume: coordinator.resumeNow,
      focus: coordinator.focusNow,
    }),
    [view, coordinator],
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
