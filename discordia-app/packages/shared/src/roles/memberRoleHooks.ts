import { useLiveRefresh } from '../live/LiveGatewayProvider';
import { useCallback, useEffect, useRef } from 'react';
import { RoleError } from './roles';
import {
  isAccessVersion,
  isMemberRoleCursor,
  type MemberRolesAdapter,
  type ServerMemberPage,
  type ServerMemberRef,
} from './memberRoles';
import {
  activeSessionKey,
  isCanonicalUuid,
  isCurrentScope,
  safeRoleError,
  useMemberScope,
  useScopedState,
  type MutableRef,
  type ScopeRef,
  type ScopedUpdate,
} from './memberRoleScope';
type RosterState = Readonly<{
  version: number;
  members: readonly ServerMemberRef[];
  accessVersion?: string;
  loaded: boolean;
  loading: boolean;
  loadingMore: boolean;
  complete: boolean;
  stale: boolean;
  nextCursor: string | null;
  visitedCursors: readonly string[];
  error?: RoleError;
}>;

function emptyRosterState(version: number, error?: RoleError): RosterState {
  return {
    version,
    members: [],
    loaded: false,
    loading: false,
    loadingMore: false,
    complete: false,
    stale: false,
    nextCursor: null,
    visitedCursors: [],
    ...(error ? { error } : {}),
  };
}

/** Clear identities on access, revision, cursor, or integrity loss; transient failures retain observations only as stale/incomplete. */
function rosterFailure(
  previous: RosterState,
  error: RoleError,
  version: number,
): RosterState {
  if (
    error.code === 'session_expired' ||
    error.code === 'forbidden' ||
    error.code === 'unavailable' ||
    error.code === 'version_conflict' ||
    error.code === 'invalid_cursor' ||
    error.code === 'unexpected_response'
  ) {
    return emptyRosterState(version, error);
  }
  return {
    ...previous,
    loading: false,
    loadingMore: false,
    complete: false,
    stale: previous.loaded,
    error,
  };
}

/** Continuations must retain one access revision and advance without cursor cycles; pages do not form a roster lease. */
function rosterPageError(
  previous: RosterState,
  page: ServerMemberPage,
  serverId: string,
  cursor: string | null,
): RoleError | undefined {
  if (
    !page ||
    page.serverId !== serverId ||
    !isAccessVersion(page.accessVersion) ||
    !Array.isArray(page.members) ||
    page.members.length > 50 ||
    !isMemberRoleCursor(page.nextCursor)
  ) {
    return new RoleError('unexpected_response');
  }
  if (cursor !== null && previous.accessVersion !== page.accessVersion) {
    return new RoleError('version_conflict');
  }
  if (cursor !== null && previous.nextCursor !== cursor) {
    return new RoleError('invalid_cursor');
  }
  if (
    cursor !== null &&
    page.nextCursor !== null &&
    (page.nextCursor === cursor ||
      previous.visitedCursors.includes(page.nextCursor))
  ) {
    return new RoleError('invalid_cursor');
  }
  return undefined;
}

/** Preserve first-seen service order by membership incarnation and reject contradictory user-to-membership identities. */
function mergeRosterMembers(
  previous: readonly ServerMemberRef[],
  current: readonly ServerMemberRef[],
): readonly ServerMemberRef[] | RoleError {
  const members = new Map(
    previous.map((member) => [member.membershipId, member]),
  );
  const membershipsByUser = new Map(
    previous.map((member) => [member.userId, member.membershipId]),
  );
  for (const member of current) {
    if (
      !member ||
      typeof member !== 'object' ||
      !isCanonicalUuid(member.membershipId) ||
      !isCanonicalUuid(member.userId)
    ) {
      return new RoleError('unexpected_response');
    }
    const prior = members.get(member.membershipId);
    if (prior && prior.userId !== member.userId) {
      return new RoleError('unexpected_response');
    }
    const existingMembership = membershipsByUser.get(member.userId);
    if (existingMembership && existingMembership !== member.membershipId) {
      return new RoleError('unexpected_response');
    }
    members.set(member.membershipId, member);
    membershipsByUser.set(member.userId, member.membershipId);
  }
  return [...members.values()];
}

/** A roster is complete only when Servers returns a null cursor; each refresh starts a new observed chain. */
function rosterPageState(
  previous: RosterState,
  page: ServerMemberPage,
  serverId: string,
  cursor: string | null,
  version: number,
): RosterState {
  const error = rosterPageError(previous, page, serverId, cursor);
  if (error) return emptyRosterState(version, error);
  const members = mergeRosterMembers(
    cursor === null ? [] : previous.members,
    page.members,
  );
  if (members instanceof RoleError) return emptyRosterState(version, members);
  const visitedCursors = cursor === null ? [] : [...previous.visitedCursors];
  if (page.nextCursor !== null) visitedCursors.push(page.nextCursor);
  return {
    version,
    members,
    accessVersion: page.accessVersion,
    loaded: true,
    loading: false,
    loadingMore: false,
    complete: page.nextCursor === null,
    stale: false,
    nextCursor: page.nextCursor,
    visitedCursors,
  };
}

type RosterRead = Readonly<{
  version: number;
  sessionKey: string;
  controller: AbortController;
}>;
type RosterContext = Readonly<{
  version: number;
  serverId: string;
  adapter: MemberRolesAdapter;
  scopeRef: ScopeRef;
  active: MutableRef<RosterRead | undefined>;
  mounted: MutableRef<boolean>;
  update: ScopedUpdate<RosterState>;
}>;

/** Admit a completion only for the active request, mounted scope, and same logical login. */
function isCurrentRosterRead(
  context: RosterContext,
  operation: RosterRead,
): boolean {
  return (
    context.active.current === operation &&
    context.scopeRef.current.version === operation.version &&
    !operation.controller.signal.aborted &&
    context.mounted.current &&
    activeSessionKey() === operation.sessionKey
  );
}

async function finishRosterRead(
  context: RosterContext,
  operation: RosterRead,
  cursor: string | null,
): Promise<void> {
  try {
    const page = await context.adapter.listMembers(
      context.serverId,
      cursor,
      operation.controller.signal,
    );
    if (isCurrentRosterRead(context, operation)) {
      context.update(operation.version, (previous) =>
        rosterPageState(
          previous,
          page,
          context.serverId,
          cursor,
          operation.version,
        ),
      );
    }
  } catch (failure) {
    if (isCurrentRosterRead(context, operation)) {
      const error = safeRoleError(failure, 'network_error');
      context.update(operation.version, (previous) =>
        rosterFailure(previous, error, operation.version),
      );
    }
  } finally {
    if (context.active.current === operation)
      context.active.current = undefined;
  }
}

/** Install the read lock before awaiting; replacement aborts and retires the prior page request. */
async function loadRosterPage(
  context: RosterContext,
  cursor: string | null,
  replaceCurrent: boolean,
): Promise<void> {
  if (!isCurrentScope(context.scopeRef, context.version, context.mounted))
    return;
  const previous = context.active.current;
  if (previous?.version === context.version && !replaceCurrent) return;
  if (previous) {
    previous.controller.abort();
    if (context.active.current === previous) context.active.current = undefined;
  }
  const sessionKey = context.scopeRef.current.sessionKey;
  if (!sessionKey || activeSessionKey() !== sessionKey) {
    context.update(context.version, () =>
      emptyRosterState(context.version, new RoleError('session_expired')),
    );
    return;
  }
  const operation: RosterRead = {
    version: context.version,
    sessionKey,
    controller: new AbortController(),
  };
  context.active.current = operation;
  context.update(context.version, (state) => ({
    ...state,
    loading: cursor === null,
    loadingMore: cursor !== null,
    error: undefined,
  }));
  await finishRosterRead(context, operation, cursor);
}

type LoadRosterPage = (
  cursor: string | null,
  replaceCurrent: boolean,
) => Promise<void>;

function useRosterLoader(context: RosterContext): LoadRosterPage {
  const { version, serverId, adapter, scopeRef, active, mounted, update } =
    context;
  return useCallback(
    (cursor: string | null, replaceCurrent: boolean) =>
      loadRosterPage(
        { version, serverId, adapter, scopeRef, active, mounted, update },
        cursor,
        replaceCurrent,
      ),
    [adapter, scopeRef, serverId, update, version],
  );
}

/** Start discovery on mount and abort its scoped request on cleanup so late results cannot restore retired state. */
function useRosterLifecycle(
  loadPage: LoadRosterPage,
  active: MutableRef<RosterRead | undefined>,
  mounted: MutableRef<boolean>,
  version: number,
): void {
  useEffect(() => {
    mounted.current = true;
    void loadPage(null, true);
    return () => {
      mounted.current = false;
      const operation = active.current;
      if (operation?.version === version) {
        operation.controller.abort();
        if (active.current === operation) active.current = undefined;
      }
    };
  }, [active, loadPage, mounted, version]);
}

function useRosterLoadMore(
  state: RosterState,
  loadPage: LoadRosterPage,
): () => Promise<void> {
  return useCallback(() => {
    if (
      state.loading ||
      state.loadingMore ||
      state.nextCursor === null ||
      state.error?.code === 'invalid_cursor' ||
      state.error?.code === 'version_conflict'
    ) {
      return Promise.resolve();
    }
    return loadPage(state.nextCursor, false);
  }, [loadPage, state]);
}

function rosterHookResult(
  state: RosterState,
  loadMore: () => Promise<void>,
  refresh: () => Promise<void>,
) {
  return {
    members: state.members,
    accessVersion: state.accessVersion,
    loaded: state.loaded,
    loading: state.loading,
    loadingMore: state.loadingMore,
    complete: state.complete,
    stale: state.stale,
    nextCursor: state.nextCursor,
    hasMore:
      state.nextCursor !== null &&
      state.error?.code !== 'invalid_cursor' &&
      state.error?.code !== 'version_conflict',
    error: state.error,
    loadMore,
    refresh,
  };
}

/** Discover current membership incarnations in Servers order. Each page is a
 * separate authorization and revision check, so matching pages are only a
 * display observation, never a roster lease. Scope changes retire reads;
 * transient failures mark prior observations stale, while access loss clears
 * protected identities.
 */
export function useRoleManagementMembers(
  serverId: string,
  adapter: MemberRolesAdapter,
) {
  const scope = useMemberScope(serverId, null, adapter);
  const { state, update } = useScopedState(scope.scopeRef, emptyRosterState);
  const active = useRef<RosterRead | undefined>(undefined);
  const mounted = useRef(false);
  const version = scope.version;
  const context = {
    version,
    serverId,
    adapter,
    scopeRef: scope.scopeRef,
    active,
    mounted,
    update,
  };
  const loadPage = useRosterLoader(context);
  useRosterLifecycle(loadPage, active, mounted, version);
  const refresh = useCallback(() => loadPage(null, true), [loadPage]);
  useLiveRefresh(
    [
      'server.member.joined',
      'server.member.removed',
      'server.member.roles_updated',
    ],
    () => void refresh(),
    serverId,
  );
  const loadMore = useRosterLoadMore(state, loadPage);
  return rosterHookResult(state, loadMore, refresh);
}

export { useMemberRoleAssignments } from './memberRoleAssignments';
