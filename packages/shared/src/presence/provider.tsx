import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type PropsWithChildren,
} from 'react';
import { getSessionState, subscribeToSession } from '../auth/activeSession';
import { PresenceSession, type PresenceSnapshot } from './session';
import type { PresenceAdapter } from './protocol';

const Context = createContext<PresenceSession | null>(null);
const empty: PresenceSnapshot = {
  connection: 'unavailable',
  statuses: new Map(),
  limited: false,
};
const noopSubscribe = () => () => {};
const getEmpty = () => empty;

/** Keep the login owner across navigation and token renewal, with platform-only
 * event binding. No DOM or native APIs enter the shared lease coordinator.
 */
export function PresenceProvider({
  adapter,
  bindLifecycle,
  createId,
  children,
}: PropsWithChildren<{
  adapter: PresenceAdapter;
  bindLifecycle: (owner: PresenceSession) => () => void;
  createId?: () => string;
}>) {
  const { session } = useSyncExternalStore(
    subscribeToSession,
    getSessionState,
    getSessionState,
  );
  const userId = session?.identity.userId;
  const sessionId = session?.identity.sessionId;
  const owner = useMemo(
    () => (userId && sessionId ? new PresenceSession(adapter, createId) : null),
    [adapter, createId, userId, sessionId],
  );
  useEffect(() => {
    if (!owner) return;
    owner.mount();
    const unbind = bindLifecycle(owner);
    owner.start();
    return () => {
      unbind();
      owner.dispose();
    };
  }, [owner, bindLifecycle]);
  return <Context.Provider value={owner}>{children}</Context.Provider>;
}
export const useOptionalPresenceSession = () => useContext(Context);

/** Pass the current visible UUID window, not an entire historical roster.
 * Missing entries mean unavailable; confirmed absent users are explicit offline.
 */
export function usePresence(userIds: readonly string[]) {
  const owner = useOptionalPresenceSession();
  const key = [...new Set(userIds.map((id) => id.toLowerCase()))]
    .sort()
    .join(',');
  useEffect(() => owner?.observe(key ? key.split(',') : []), [owner, key]);
  return useSyncExternalStore(
    owner?.subscribe ?? noopSubscribe,
    owner?.getSnapshot ?? getEmpty,
    getEmpty,
  );
}
