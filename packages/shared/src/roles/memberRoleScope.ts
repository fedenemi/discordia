import { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import { RoleError } from './roles';
import type { MemberRolesAdapter } from './memberRoles';

const getSessionSnapshot = () => getActiveSession();
const getServerSessionSnapshot = () => undefined;
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;

export type MemberScope = Readonly<{
  serverId: string;
  membershipId: string | null;
  adapter: MemberRolesAdapter;
  sessionKey: string | null;
  version: number;
}>;

export type ScopeRef = Readonly<{ current: MemberScope }>;
export type MutableRef<T> = { current: T };
export type Versioned = Readonly<{ version: number }>;
export type ScopedUpdate<T extends Versioned> = (
  version: number,
  change: (current: T) => T,
) => void;

/** Token renewal preserves this (userId, sessionId) login scope; a new login does not. */
function logicalSessionKey(identity: {
  userId: string;
  sessionId: string;
}): string {
  return `${identity.userId}\u0000${identity.sessionId}`;
}

export function activeSessionKey(): string | null {
  const session = getActiveSession();
  return session ? logicalSessionKey(session.identity) : null;
}

/** Retire protected work when its server, membership incarnation, adapter, or logical login changes. */
export function useMemberScope(
  serverId: string,
  membershipId: string | null,
  adapter: MemberRolesAdapter,
) {
  const session = useSyncExternalStore(
    subscribeToSession,
    getSessionSnapshot,
    getServerSessionSnapshot,
  );
  const sessionKey = session ? logicalSessionKey(session.identity) : null;
  const scopeRef = useRef<MemberScope>({
    serverId,
    membershipId,
    adapter,
    sessionKey,
    version: 0,
  });
  const previous = scopeRef.current;
  if (
    previous.serverId !== serverId ||
    previous.membershipId !== membershipId ||
    previous.adapter !== adapter ||
    previous.sessionKey !== sessionKey
  ) {
    scopeRef.current = {
      serverId,
      membershipId,
      adapter,
      sessionKey,
      version: previous.version + 1,
    };
  }
  return { version: scopeRef.current.version, scopeRef };
}

/** Hide state from an older scope immediately and reject its late asynchronous updates. */
export function useScopedState<T extends Versioned>(
  scopeRef: ScopeRef,
  initialState: (version: number, error?: RoleError) => T,
) {
  const [stored, setStored] = useState<T>(() =>
    initialState(scopeRef.current.version),
  );
  const update = useCallback<ScopedUpdate<T>>(
    (version, change) => {
      setStored((previous) => {
        if (scopeRef.current.version !== version) return previous;
        const current =
          previous.version === version ? previous : initialState(version);
        return change(current);
      });
    },
    [initialState, scopeRef],
  );
  const version = scopeRef.current.version;
  return {
    state: stored.version === version ? stored : initialState(version),
    update,
  };
}

export function isCurrentScope(
  scopeRef: ScopeRef,
  version: number,
  mounted: MutableRef<boolean>,
): boolean {
  return mounted.current && scopeRef.current.version === version;
}

export function safeRoleError(
  error: unknown,
  fallback: RoleError['code'],
): RoleError {
  return error instanceof RoleError
    ? new RoleError(error.code)
    : new RoleError(fallback);
}

export function isCanonicalUuid(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value);
}
