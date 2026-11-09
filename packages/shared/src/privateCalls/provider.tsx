import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type PropsWithChildren,
} from 'react';
import { getSessionState, subscribeToSession } from '../auth/activeSession';
import { PrivateCallSession, type PrivateCallOptions } from './session';

const Context = createContext<PrivateCallSession | null>(null);
/** Logical login, rather than token refresh or the current route, owns receipt
 * and capture. The owner also subscribes synchronously so logout closes media
 * before React has rendered the replacement account.
 */
export function PrivateCallsProvider({
  options,
  bindLifecycle,
  children,
}: PropsWithChildren<{
  options: PrivateCallOptions;
  bindLifecycle: (owner: PrivateCallSession) => () => void;
}>) {
  const { session } = useSyncExternalStore(
    subscribeToSession,
    getSessionState,
    getSessionState,
  );
  const user = session?.identity.userId;
  const login = session?.identity.sessionId;
  const owner = useMemo(
    () => (user && login ? new PrivateCallSession(options) : null),
    [options, user, login],
  );
  useEffect(() => {
    if (!owner) return;
    owner.mount();
    const unbind = bindLifecycle(owner);
    return () => {
      unbind();
      owner.dispose();
    };
  }, [owner, bindLifecycle]);
  return <Context.Provider value={owner}>{children}</Context.Provider>;
}
export function usePrivateCallOwner() {
  return useContext(Context);
}
export function usePrivateCallState(owner: PrivateCallSession) {
  return useSyncExternalStore(
    owner.subscribe,
    owner.getSnapshot,
    owner.getSnapshot,
  );
}

export function privateCallLabel(
  state: ReturnType<PrivateCallSession['getSnapshot']>,
) {
  const call = state.call;
  if (!call) return '';
  if (call.state === 'ended')
    return {
      rejected: 'Llamada rechazada',
      cancelled: 'Llamada cancelada',
      hung_up: 'Llamada finalizada',
      no_answer: 'No hubo respuesta',
      disconnected: 'Se desconectó un participante',
      transport_unavailable: 'Se interrumpió la conexión',
    }[call.reason!];
  if (state.connection !== 'ready')
    return 'Llamada interrumpida; recuperando su estado';
  if (state.incoming) return 'Llamada entrante';
  if (!state.selected) return 'Llamada en otro dispositivo';
  if (call.state === 'ringing') return 'Llamando…';
  return {
    idle: 'Audio cerrado',
    microphone: 'Abriendo micrófono…',
    connecting: 'Conectando audio…',
    connected: 'Llamada conectada',
  }[state.media];
}
