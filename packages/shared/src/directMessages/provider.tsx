import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type PropsWithChildren,
} from 'react';
import { getSessionState, subscribeToSession } from '../auth/activeSession';
import type { ProfileSummariesReader } from '../profile/gatewayProfileNames';
import { DirectSession } from './session';
import type { DirectAdapter } from './protocol';

const defaultId = () => globalThis.crypto.randomUUID();
const Context = createContext<DirectSession | null>(null);
/** Retain across navigation and token renewal, retire synchronously by login key.
 * Platform bindings supply visibility; neither DOM nor native APIs enter Shared.
 */
export function DirectMessagesProvider({
  adapter,
  names,
  createId = defaultId,
  bindLifecycle,
  children,
}: PropsWithChildren<{
  adapter: DirectAdapter;
  names: ProfileSummariesReader;
  createId?: () => string;
  bindLifecycle: (owner: DirectSession) => () => void;
}>) {
  const { session } = useSyncExternalStore(
    subscribeToSession,
    getSessionState,
    getSessionState,
  );
  const userId = session?.identity.userId;
  const sessionId = session?.identity.sessionId;
  // UUID generation is sampled only for a new attempt, never for rerenders.
  const owner = useMemo(
    () =>
      userId && sessionId ? new DirectSession(adapter, names, createId) : null,
    [adapter, names, userId, sessionId, createId],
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
export function useOptionalDirectSession() {
  return useContext(Context);
}
export function useDirectMessages() {
  const owner = useContext(Context);
  if (!owner)
    throw new Error('Direct messages require an authenticated provider');
  return useSyncExternalStore(
    owner.subscribe,
    owner.getSnapshot,
    owner.getSnapshot,
  );
}
