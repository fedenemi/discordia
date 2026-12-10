import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type PropsWithChildren,
} from 'react';

import { getSessionState, subscribeToSession } from '../auth/activeSession';
import {
  VoiceRoomSession,
  type VoiceRoomOptions,
  type VoiceRoomView,
} from './voiceRoomSession';

const Context = createContext<VoiceRoomSession | null>(null);

/**
 * Keep the voice room above navigation: the user stays in a voice channel
 * while reading other channels, servers or direct messages. The owner belongs
 * to the logical login (not to the access token), so a token refresh keeps the
 * room and a logout or account switch closes the microphone before the next
 * account renders. `options` must be a stable reference.
 */
export function VoiceRoomProvider({
  options,
  children,
}: PropsWithChildren<{ options: VoiceRoomOptions }>) {
  const { session } = useSyncExternalStore(
    subscribeToSession,
    getSessionState,
    getSessionState,
  );
  const user = session?.identity.userId;
  const login = session?.identity.sessionId;
  const owner = useMemo(
    () => (user && login ? new VoiceRoomSession(options) : null),
    [options, user, login],
  );
  useEffect(() => () => owner?.dispose(), [owner]);
  return <Context.Provider value={owner}>{children}</Context.Provider>;
}

/** The room owner, or `null` when voice is not wired or nobody is signed in. */
export function useVoiceRoomOwner(): VoiceRoomSession | null {
  return useContext(Context);
}

const idle: VoiceRoomView = { status: 'idle', participants: [], notice: null };
const noSubscribe = () => () => undefined;
const getIdle = () => idle;

/** Current room state; idle when there is no owner. */
export function useVoiceRoom(): VoiceRoomView {
  const owner = useVoiceRoomOwner();
  return useSyncExternalStore(
    owner?.subscribe ?? noSubscribe,
    owner?.getSnapshot ?? getIdle,
    getIdle,
  );
}
