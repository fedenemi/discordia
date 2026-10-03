import { useEffect } from 'react';
import { useNotificationSession } from '@discordia/shared';
import { bindMobileUnreadLifecycle } from './mobileUnreadLiveAdapter';

/** Suspends background reads and sockets; effect cleanup removes the AppState listener. */
export function MobileUnreadLifecycle() {
  const { suspend, resume } = useNotificationSession();
  useEffect(() => bindMobileUnreadLifecycle({ suspend, resume }), [suspend, resume]);
  return null;
}
