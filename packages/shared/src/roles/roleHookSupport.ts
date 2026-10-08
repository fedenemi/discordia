import { useRef, useSyncExternalStore } from 'react';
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

const getSessionSnapshot = () => getSessionState().session;
const getServerSessionSnapshot = () => undefined;

type Scope = Readonly<{
  serverId: string;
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

/** A role-hook scope follows the logical login, not its rotating token.
 * Renewal preserves catalog state and in-flight work; a different server,
 * adapter, or (userId, sessionId) pair retires that owner.
 */
export function useRoleScope(serverId: string, adapter: RolesAdapter) {
  const session = useSyncExternalStore(
    subscribeToSession,
    getSessionSnapshot,
    getServerSessionSnapshot,
  );
  const key = session ? sessionKey(session.identity) : null;
  const scopeRef = useRef<Scope>({
    serverId,
    adapter,
    sessionKey: key,
    version: 0,
  });
  const previous = scopeRef.current;
  if (
    previous.serverId !== serverId ||
    previous.adapter !== adapter ||
    previous.sessionKey !== key
  ) {
    scopeRef.current = {
      serverId,
      adapter,
      sessionKey: key,
      version: previous.version + 1,
    };
  }
  return { version: scopeRef.current.version, scopeRef };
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
    nextCursor: page.nextCursor,
  };
}
