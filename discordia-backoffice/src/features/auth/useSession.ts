import { useEffect, useSyncExternalStore } from 'react';

import { sessionStore } from '../../lib/auth/session';

export function useSession() {
  const state = useSyncExternalStore(sessionStore.subscribe, sessionStore.getSnapshot);
  useEffect(() => {
    void sessionStore.start();
  }, []);
  return state;
}
