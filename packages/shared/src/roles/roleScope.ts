import { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import {
  getActiveSession,
  getSessionState,
  subscribeToSession,
} from '../auth/activeSession';
import type { RolesAdapter } from './roles';

const getSessionSnapshot = () => getSessionState().session;
const getServerSessionSnapshot = () => undefined;

export type Scope = Readonly<{
  serverId: string;
  resourceId: string | null | undefined;
  adapter: RolesAdapter;
  sessionKey: string | null;
  version: number;
}>;
export type ScopeRef = Readonly<{ current: Scope }>;
export type MutableRef<T> = { current: T };

function sessionKey(identity: { userId: string; sessionId: string }): string {
  return `${identity.userId}\u0000${identity.sessionId}`;
}

/** Read the logical login identity without including its rotating access token.
 * Each new adapter action reads the current token, while a replacement login
 * retires state and outstanding work for the previous identity.
 */
export function activeSessionKey(): string | null {
  const session = getActiveSession();
  return session ? sessionKey(session.identity) : null;
}

/** Give catalog/create hooks a server scope and edit hooks an additional role
 * scope. Token renewal rerenders subscribers but does not discard drafts or
 * active work; changing the server, selected resource, adapter, or logical
 * login gives the new consumer versioned ownership.
 */
export function useRoleScope(
  serverId: string,
  adapter: RolesAdapter,
  resourceId?: string | null,
) {
  const session = useSyncExternalStore(
    subscribeToSession,
    getSessionSnapshot,
    getServerSessionSnapshot,
  );
  const key = session ? sessionKey(session.identity) : null;
  const scopeRef = useRef<Scope>({
    serverId,
    resourceId,
    adapter,
    sessionKey: key,
    version: 0,
  });
  const previous = scopeRef.current;
  if (
    previous.serverId !== serverId ||
    previous.resourceId !== resourceId ||
    previous.adapter !== adapter ||
    previous.sessionKey !== key
  ) {
    scopeRef.current = {
      serverId,
      resourceId,
      adapter,
      sessionKey: key,
      version: previous.version + 1,
    };
  }
  return { version: scopeRef.current.version, scopeRef };
}

export type VersionedState = Readonly<{ version: number }>;
export type StateChange<T extends VersionedState> = (current: T) => T;
export type ScopedUpdate<T extends VersionedState> = (
  version: number,
  change: StateChange<T>,
) => void;

/** Keep asynchronous updates tied to the render scope that started them. A
 * retired server, role, adapter, or login cannot write into the next consumer's
 * state even if its transport ignores cancellation and resolves late.
 */
export function useScopedState<T extends VersionedState>(
  scopeRef: ScopeRef,
  initialState: (version: number) => T,
) {
  const version = scopeRef.current.version;
  const [stored, setStored] = useState<T>(() => initialState(version));
  const update = useCallback<ScopedUpdate<T>>(
    (expectedVersion, change) => {
      setStored((previous) => {
        if (scopeRef.current.version !== expectedVersion) return previous;
        const current =
          previous.version === expectedVersion
            ? previous
            : initialState(expectedVersion);
        return change(current);
      });
    },
    [initialState, scopeRef],
  );
  const state = stored.version === version ? stored : initialState(version);
  return { state, update };
}
