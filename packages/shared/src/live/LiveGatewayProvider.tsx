import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import type {
  LiveDispatch,
  LiveGateway,
  LiveResync,
  LiveStatus,
} from './liveGateway';

const LiveGatewayContext = createContext<LiveGateway | undefined>(undefined);

/**
 * Own the session socket for the whole signed-in tree. Features subscribe to
 * event names through the hooks below and never open a socket for dispatch
 * data themselves. Without a provider the hooks do nothing, so a feature
 * rendered in isolation simply keeps the state it loaded.
 */
export function LiveGatewayProvider({
  gateway,
  children,
}: Readonly<{ gateway: LiveGateway; children: ReactNode }>) {
  useEffect(() => gateway.start(), [gateway]);
  return (
    <LiveGatewayContext.Provider value={gateway}>
      {children}
    </LiveGatewayContext.Provider>
  );
}

function useLatest<T>(value: T) {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  });
  return ref;
}

/** Patch held state from one event; the handler may change every render. */
export function useLiveEvent(
  event: string,
  handler: (dispatch: LiveDispatch) => void,
): void {
  const gateway = useContext(LiveGatewayContext);
  const latest = useLatest(handler);
  useEffect(
    () => gateway?.onEvent(event, (dispatch) => latest.current(dispatch)),
    [gateway, event, latest],
  );
}

/** Re-read what this feature shows when a change may have been missed. */
export function useLiveResync(handler: (resync: LiveResync) => void): void {
  const gateway = useContext(LiveGatewayContext);
  const latest = useLatest(handler);
  useEffect(
    () => gateway?.onResync((resync) => latest.current(resync)),
    [gateway, latest],
  );
}

const idle = (): LiveStatus => 'idle';
const never = () => () => undefined;

/** Drives the "Reconectando…" indicator; `idle` when signed out or unprovided. */
export function useLiveStatus(): LiveStatus {
  const gateway = useContext(LiveGatewayContext);
  return useSyncExternalStore(
    gateway?.onStatus ?? never,
    gateway?.status ?? idle,
    gateway?.status ?? idle,
  );
}
