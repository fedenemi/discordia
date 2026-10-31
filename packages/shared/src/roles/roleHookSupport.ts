import { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import {
  getActiveSession,
  getSessionState,
  subscribeToSession,
} from '../auth/activeSession';
import {
  RoleError,
  type RolePage,
  type RolesAdapter,
  type ServerRole,
} from './roles';
import { isAccessVersion } from './memberRoles';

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
export type VersionedState = Readonly<{ version: number }>;
type StateChange<T extends VersionedState> = (current: T) => T;
export type ScopedUpdate<T extends VersionedState> = (
  version: number,
  change: StateChange<T>,
) => void;

function sessionKey(identity: { userId: string; sessionId: string }): string {
  return `${identity.userId}\u0000${identity.sessionId}`;
}

export function activeSessionKey(): string | null {
  const session = getActiveSession();
  return session ? sessionKey(session.identity) : null;
}

/** A role-hook scope follows its server/resource and logical login, not its
 * rotating token.
 * Renewal preserves catalog state and in-flight work; a different server,
 * resource, adapter, or (userId, sessionId) pair retires that owner.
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

/** Keep asynchronous updates tied to the render scope that started them. A
 * retired server, resource, adapter, or login cannot write into the next
 * consumer's state even if its transport ignores cancellation and resolves late.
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

export function safeRoleError(
  error: unknown,
  fallback: RoleError['code'],
): RoleError {
  return error instanceof RoleError
    ? new RoleError(error.code)
    : new RoleError(fallback);
}

export function compareRoles(left: ServerRole, right: ServerRole): number {
  if (left.hierarchyPosition !== right.hierarchyPosition) {
    return left.hierarchyPosition - right.hierarchyPosition;
  }
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

export type RoleCatalogState = Readonly<{
  version: number;
  roles: readonly ServerRole[];
  loaded: boolean;
  loading: boolean;
  loadingMore: boolean;
  nextCursor: string | null;
  accessVersion?: string;
  error?: RoleError;
}>;

/** Merge exactly one bounded page by role identity and keep display ordering.
 * Pages are independent current reads, so this helper cannot make them a
 * snapshot or infer a missing default marker.
 */
export function mergeRolePage(
  current: RoleCatalogState,
  page: RolePage,
  cursor: string | null,
  version: number,
): RoleCatalogState {
  const invalidVersion =
    page.accessVersion !== undefined && !isAccessVersion(page.accessVersion);
  const stalledCursor = cursor !== null && current.nextCursor !== cursor;
  const mixedRevision =
    cursor !== null && current.accessVersion !== page.accessVersion;
  if (invalidVersion || stalledCursor || mixedRevision) {
    return {
      ...current,
      loading: false,
      loadingMore: false,
      error: new RoleError(
        invalidVersion
          ? 'unexpected_response'
          : stalledCursor
            ? 'invalid_cursor'
            : 'version_conflict',
      ),
    };
  }
  const roles =
    cursor === null
      ? [...page.roles]
      : [
          ...new Map(
            [...current.roles, ...page.roles].map((role) => [role.id, role]),
          ).values(),
        ].sort(compareRoles);
  return {
    version,
    roles,
    loaded: true,
    loading: false,
    loadingMore: false,
    accessVersion: page.accessVersion,
    nextCursor: page.nextCursor,
    error: undefined,
  };
}
