import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import {
  RoleError,
  type RoleMember,
  type RoleMemberPage,
  type RoleMembersAdapter,
} from './roles';

const getSessionSnapshot = () => getActiveSession();
const getServerSessionSnapshot = () => undefined;

type MemberScope = Readonly<{
  serverId: string;
  roleId: string | null;
  adapter: RoleMembersAdapter;
  sessionKey: string | null;
  version: number;
}>;
type ScopeRef = Readonly<{ current: MemberScope }>;
type MutableRef<T> = { current: T };

function logicalSessionKey(identity: {
  userId: string;
  sessionId: string;
}): string {
  return `${identity.userId}\u0000${identity.sessionId}`;
}

function activeSessionKey(): string | null {
  const session = getActiveSession();
  return session ? logicalSessionKey(session.identity) : null;
}

function useMemberScope(
  serverId: string,
  roleId: string | null,
  adapter: RoleMembersAdapter,
) {
  const session = useSyncExternalStore(
    subscribeToSession,
    getSessionSnapshot,
    getServerSessionSnapshot,
  );
  const key = session ? logicalSessionKey(session.identity) : null;
  const scopeRef = useRef<MemberScope>({
    serverId,
    roleId,
    adapter,
    sessionKey: key,
    version: 0,
  });
  const previous = scopeRef.current;
  if (
    previous.serverId !== serverId ||
    previous.roleId !== roleId ||
    previous.adapter !== adapter ||
    previous.sessionKey !== key
  ) {
    scopeRef.current = {
      serverId,
      roleId,
      adapter,
      sessionKey: key,
      version: previous.version + 1,
    };
  }
  return { version: scopeRef.current.version, scopeRef };
}

type MemberState = Readonly<{
  version: number;
  members: readonly RoleMember[];
  loaded: boolean;
  loading: boolean;
  loadingMore: boolean;
  stale: boolean;
  nextCursor: string | null;
  error?: RoleError;
}>;
type StateChange = (current: MemberState) => MemberState;
type ScopedUpdate = (version: number, change: StateChange) => void;

function emptyMemberState(version: number, error?: RoleError): MemberState {
  return {
    version,
    members: [],
    loaded: false,
    loading: false,
    loadingMore: false,
    stale: false,
    nextCursor: null,
    ...(error ? { error } : {}),
  };
}

function useMemberState(scopeRef: ScopeRef) {
  const [stored, setStored] = useState(() =>
    emptyMemberState(scopeRef.current.version),
  );
  const update = useCallback<ScopedUpdate>(
    (version, change) => {
      setStored((previous) => {
        if (scopeRef.current.version !== version) return previous;
        const current =
          previous.version === version ? previous : emptyMemberState(version);
        return change(current);
      });
    },
    [scopeRef],
  );
  const version = scopeRef.current.version;
  return {
    state: stored.version === version ? stored : emptyMemberState(version),
    update,
  };
}

type MemberRead = Readonly<{
  version: number;
  sessionKey: string;
  controller: AbortController;
}>;
type MemberContext = Readonly<{
  version: number;
  serverId: string;
  roleId: string;
  adapter: RoleMembersAdapter;
  scopeRef: ScopeRef;
  active: MutableRef<MemberRead | undefined>;
  update: ScopedUpdate;
}>;

function isCurrentRead(context: MemberContext, operation: MemberRead): boolean {
  return (
    context.active.current === operation &&
    context.scopeRef.current.version === operation.version &&
    !operation.controller.signal.aborted &&
    activeSessionKey() === operation.sessionKey
  );
}

function pageState(
  previous: MemberState,
  page: RoleMemberPage,
  cursor: string | null,
  version: number,
): MemberState {
  return {
    version,
    members:
      cursor === null
        ? [...page.members]
        : [...previous.members, ...page.members],
    loaded: true,
    loading: false,
    loadingMore: false,
    stale: false,
    nextCursor: page.nextCursor,
  };
}

function failureState(
  previous: MemberState,
  error: RoleError,
  version: number,
): MemberState {
  if (
    error.code === 'session_expired' ||
    error.code === 'forbidden' ||
    error.code === 'unavailable'
  ) {
    return emptyMemberState(version, error);
  }
  return {
    ...previous,
    loading: false,
    loadingMore: false,
    stale: previous.loaded,
    nextCursor: error.code === 'invalid_cursor' ? null : previous.nextCursor,
    error,
  };
}

function safeMemberError(error: unknown): RoleError {
  return error instanceof RoleError
    ? new RoleError(error.code)
    : new RoleError('network_error');
}

async function finishMemberPage(
  context: MemberContext,
  operation: MemberRead,
  cursor: string | null,
): Promise<void> {
  try {
    const page = await context.adapter.listMembers(
      context.serverId,
      context.roleId,
      cursor,
      operation.controller.signal,
    );
    if (isCurrentRead(context, operation)) {
      context.update(operation.version, (previous) =>
        pageState(previous, page, cursor, operation.version),
      );
    }
  } catch (failure) {
    if (isCurrentRead(context, operation)) {
      const error = safeMemberError(failure);
      context.update(operation.version, (previous) =>
        failureState(previous, error, operation.version),
      );
    }
  } finally {
    if (context.active.current === operation) {
      context.active.current = undefined;
    }
  }
}

async function loadMemberPage(
  context: MemberContext,
  cursor: string | null,
  replaceCurrent: boolean,
): Promise<void> {
  if (context.scopeRef.current.version !== context.version) return;
  const previous = context.active.current;
  if (previous?.version === context.version && !replaceCurrent) return;
  if (previous) {
    previous.controller.abort();
    if (context.active.current === previous) context.active.current = undefined;
  }
  const sessionKey = context.scopeRef.current.sessionKey;
  if (!sessionKey || activeSessionKey() !== sessionKey) {
    context.update(context.version, () =>
      emptyMemberState(context.version, new RoleError('session_expired')),
    );
    return;
  }
  const operation: MemberRead = {
    version: context.version,
    sessionKey,
    controller: new AbortController(),
  };
  context.active.current = operation;
  context.update(context.version, (state) => ({
    ...state,
    loading: cursor === null,
    loadingMore: cursor !== null,
  }));
  await finishMemberPage(context, operation, cursor);
}

function useMemberLifecycle(
  version: number,
  roleId: string | null,
  loadPage: (cursor: string | null, replaceCurrent: boolean) => Promise<void>,
  active: MutableRef<MemberRead | undefined>,
): void {
  useEffect(() => {
    if (roleId !== null && active.current?.version !== version) {
      void loadPage(null, true);
    }
    return () => {
      const operation = active.current;
      if (operation?.version === version) {
        operation.controller.abort();
        if (active.current === operation) active.current = undefined;
      }
    };
  }, [active, loadPage, roleId, version]);
}

function useMemberActions(
  roleId: string | null,
  state: MemberState,
  loadPage: (cursor: string | null, replaceCurrent: boolean) => Promise<void>,
) {
  const refresh = useCallback(
    () => (roleId === null ? Promise.resolve() : loadPage(null, true)),
    [loadPage, roleId],
  );
  const loadMore = useCallback(() => {
    if (
      roleId === null ||
      state.loading ||
      state.loadingMore ||
      state.nextCursor === null ||
      state.error?.code === 'invalid_cursor'
    ) {
      return Promise.resolve();
    }
    return loadPage(state.nextCursor, false);
  }, [loadPage, roleId, state]);
  return {
    refresh,
    loadMore,
    hasMore:
      state.nextCursor !== null && state.error?.code !== 'invalid_cursor',
  };
}

/** Own one selected role's bounded membership observations. Servers checks
 * current authority for every page, so accumulated rows are not a snapshot or
 * authorization lease. Membership IDs preserve leave-and-rejoin incarnations;
 * transient failures retain prior rows as stale, while a lost session, scope,
 * or permission clears them. Invalid cursors stop paging until explicit
 * refresh. Role/server/adapter/logical-session changes retire old work, but
 * renewal of the same login keeps observations and active reads intact.
 */
export function useRoleMembers(
  serverId: string,
  roleId: string | null,
  adapter: RoleMembersAdapter,
) {
  const scope = useMemberScope(serverId, roleId, adapter);
  const { state, update } = useMemberState(scope.scopeRef);
  const active = useRef<MemberRead | undefined>(undefined);
  const version = scope.version;
  const loadPage = useCallback(
    (cursor: string | null, replaceCurrent: boolean) => {
      if (roleId === null) return Promise.resolve();
      return loadMemberPage(
        {
          version,
          serverId,
          roleId,
          adapter,
          scopeRef: scope.scopeRef,
          active,
          update,
        },
        cursor,
        replaceCurrent,
      );
    },
    [adapter, roleId, scope.scopeRef, serverId, update, version],
  );
  useMemberLifecycle(version, roleId, loadPage, active);
  const actions = useMemberActions(roleId, state, loadPage);
  return {
    members: state.members,
    loaded: state.loaded,
    loading: state.loading,
    loadingMore: state.loadingMore,
    stale: state.stale,
    nextCursor: state.nextCursor,
    error: state.error,
    ...actions,
  };
}
