import { useEffect } from 'react';
import { useNotificationSession } from '@discordia/shared';
import { bindWebUnreadLifecycle } from './webUnreadLiveAdapter';

/** Binds browser focus/visibility events; the effect cleanup removes those listeners. */
export function WebUnreadLifecycle() {
  const { focus } = useNotificationSession();
  useEffect(() => bindWebUnreadLifecycle({ focus }), [focus]);
  return null;
}
