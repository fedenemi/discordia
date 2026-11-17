import { useCallback, useEffect, useRef } from 'react';
import { useLiveMemberRoleAssignments } from './liveMemberRoleAssignments';
import { RoleError } from './roles';
import {
  compareAccessVersions,
  isAccessVersion,
  isMemberRoleCursor,
  type MemberPermissionPresentation,
  type MemberRoleChangeResult,
  type MemberRolePage,
  type MemberRolesAdapter,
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
type AssignmentState = Readonly<{
  version: number;
  userId?: string;
  assignedRoleIds: readonly string[];
  accessVersion?: string;
  permissionPresentation?: MemberPermissionPresentation;
  loaded: boolean;
  loading: boolean;
  loadingMore: boolean;
  complete: boolean;
  stale: boolean;
  nextCursor: string | null;
  visitedCursors: readonly string[];
  error?: RoleError;
  busy: boolean;
  lastMutation?: MemberRoleChangeResult;
  mutationError?: RoleError;
  uncertain: boolean;
  refreshError?: RoleError;
  revisionFloor?: string;
}>;

function emptyAssignmentState(
  version: number,
  error?: RoleError,
): AssignmentState {
  return {
    version,
    assignedRoleIds: [],
    loaded: false,
    loading: false,
    loadingMore: false,
    complete: false,
    stale: false,
    nextCursor: null,
    visitedCursors: [],
    busy: false,
    uncertain: false,
    ...(error ? { error } : {}),
  };
}

function isSortedUniqueRoleIds(value: unknown): value is string[] {
  if (!Array.isArray(value) || value.length > 50) return false;
  let previous = '';
  for (const roleId of value) {
    if (!isCanonicalUuid(roleId) || roleId <= previous) return false;
    previous = roleId;
  }
  return true;
}

function memberRolePageError(
  value: unknown,
  serverId: string,
  membershipId: string,
): RoleError | undefined {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !('serverId' in value) ||
    !('membershipId' in value) ||
    !('userId' in value) ||
    !('accessVersion' in value) ||
    !('assignedRoleIds' in value) ||
    !('permissionPresentation' in value) ||
    !('nextCursor' in value)
  ) {
    return new RoleError('unexpected_response');
  }
  const page = value as MemberRolePage;
  if (
    !isCanonicalUuid(page.serverId) ||
    page.serverId !== serverId ||
    !isCanonicalUuid(page.membershipId) ||
    page.membershipId !== membershipId ||
    !isCanonicalUuid(page.userId) ||
    !isAccessVersion(page.accessVersion) ||
    !isSortedUniqueRoleIds(page.assignedRoleIds) ||
    !isMemberRoleCursor(page.nextCursor) ||
    !page.permissionPresentation ||
    page.permissionPresentation.scope !== 'server'
  ) {
    return new RoleError('unexpected_response');
  }
  return undefined;
}

type AssignmentMerge = Readonly<{
  state?: AssignmentState;
  error?: RoleError;
}>;

/** Continuations require the same membership/user and exact access revision; repeated cursors invalidate the chain. */
function assignmentContinuationError(
  previous: AssignmentState,
  page: MemberRolePage,
  cursor: string | null,
): RoleError | undefined {
  if (cursor !== null && previous.nextCursor !== cursor) {
    return new RoleError('invalid_cursor');
  }
  if (
    cursor !== null &&
    (!previous.loaded ||
      previous.userId !== page.userId ||
      previous.accessVersion !== page.accessVersion)
  ) {
    return new RoleError(
      previous.accessVersion !== page.accessVersion
        ? 'version_conflict'
        : 'unexpected_response',
    );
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

/** Combine only compatible pages; completeness needs a null cursor, while newer presentation can reflect mute expiry at that revision. */
function mergeAssignmentPage(
  previous: AssignmentState,
  page: MemberRolePage,
  serverId: string,
  membershipId: string,
  cursor: string | null,
  version: number,
): AssignmentMerge {
  const invalid = memberRolePageError(page, serverId, membershipId);
  if (invalid) return { error: invalid };
  const continuationError = assignmentContinuationError(previous, page, cursor);
  if (continuationError) return { error: continuationError };
  const roleIds = new Set(cursor === null ? [] : previous.assignedRoleIds);
  for (const roleId of page.assignedRoleIds) roleIds.add(roleId);
  const visitedCursors = cursor === null ? [] : [...previous.visitedCursors];
  if (page.nextCursor !== null) visitedCursors.push(page.nextCursor);
  return {
    state: {
      ...previous,
      version,
      userId: page.userId,
      assignedRoleIds: [...roleIds].sort(),
      accessVersion: page.accessVersion,
      permissionPresentation: page.permissionPresentation,
      loaded: true,
      loading: false,
      loadingMore: false,
      complete: page.nextCursor === null,
      stale: false,
      nextCursor: page.nextCursor,
      visitedCursors,
      error: undefined,
    },
  };
}

type ReadDestination = 'read' | 'refresh';

/** Clear protected data on access, revision, cursor, or integrity loss; transient failures retain it only as stale and incomplete. */
function assignmentReadFailure(
  previous: AssignmentState,
  error: RoleError,
  version: number,
  destination: ReadDestination,
  forceClear = false,
  forceStale = false,
): AssignmentState {
  const clearsProtected =
    forceClear ||
    error.code === 'session_expired' ||
    error.code === 'forbidden' ||
    error.code === 'unavailable' ||
    error.code === 'version_conflict' ||
    error.code === 'invalid_cursor' ||
    error.code === 'unexpected_response';
  const errorState =
    destination === 'refresh' ? { refreshError: error } : { error };
  if (clearsProtected) {
    const empty = emptyAssignmentState(version);
    return {
      ...empty,
      busy: previous.busy,
      lastMutation: previous.lastMutation,
      mutationError: previous.mutationError,
      uncertain: previous.uncertain,
      revisionFloor: previous.revisionFloor,
      ...errorState,
    };
  }
  return {
    ...previous,
    loading: false,
    loadingMore: false,
    complete: false,
    stale: forceStale || previous.loaded,
    ...errorState,
  };
}

type AssignmentRead = Readonly<{
  version: number;
  sessionKey: string;
  controller: AbortController;
  destination: ReadDestination;
  minimumVersion?: string;
}>;
type AssignmentMutation = Readonly<{
  version: number;
  sessionKey: string;
  controller: AbortController;
}>;
type AssignmentContext = Readonly<{
  version: number;
  serverId: string;
  membershipId: string | null;
  adapter: MemberRolesAdapter;
  scopeRef: ScopeRef;
  activeRead: MutableRef<AssignmentRead | undefined>;
  activeMutation: MutableRef<AssignmentMutation | undefined>;
  mounted: MutableRef<boolean>;
  state: MutableRef<AssignmentState>;
  update: ScopedUpdate<AssignmentState>;
}>;

function isCurrentAssignmentRead(
  context: AssignmentContext,
  operation: AssignmentRead,
): boolean {
  return (
    context.activeRead.current === operation &&
    context.scopeRef.current.version === operation.version &&
    !operation.controller.signal.aborted &&
    context.mounted.current &&
    activeSessionKey() === operation.sessionKey
  );
}

/** A page below the remembered commit floor cannot reconcile state; keep prior data stale and require a later read at or above it. */
function belowCommitRevision(
  previous: AssignmentState,
  version: number,
  destination: ReadDestination,
): AssignmentState {
  const conflict = new RoleError('version_conflict');
  return {
    ...previous,
    version,
    loading: false,
    loadingMore: false,
    complete: false,
    stale: true,
    nextCursor: null,
    ...(destination === 'refresh'
      ? { refreshError: conflict }
      : { error: conflict }),
  };
}

function updateAssignmentReadFailure(
  context: AssignmentContext,
  operation: AssignmentRead,
  error: RoleError,
  forceStale = false,
): void {
  context.update(operation.version, (previous) =>
    assignmentReadFailure(
      previous,
      error,
      operation.version,
      operation.destination,
      false,
      forceStale,
    ),
  );
}

function applyAssignmentPage(
  context: AssignmentContext,
  operation: AssignmentRead,
  cursor: string | null,
  membershipId: string,
  page: MemberRolePage,
): void {
  if (!isCurrentAssignmentRead(context, operation)) return;
  const invalid = memberRolePageError(page, context.serverId, membershipId);
  if (invalid) {
    updateAssignmentReadFailure(context, operation, invalid);
    return;
  }
  if (
    cursor === null &&
    operation.minimumVersion &&
    compareAccessVersions(page.accessVersion, operation.minimumVersion) < 0
  ) {
    context.update(operation.version, (previous) =>
      belowCommitRevision(previous, operation.version, operation.destination),
    );
    return;
  }
  context.update(operation.version, (previous) => {
    const merged = mergeAssignmentPage(
      previous,
      page,
      context.serverId,
      membershipId,
      cursor,
      operation.version,
    );
    if (merged.error) {
      return assignmentReadFailure(
        previous,
        merged.error,
        operation.version,
        operation.destination,
      );
    }
    return {
      ...merged.state!,
      ...(operation.destination === 'refresh'
        ? { refreshError: undefined }
        : {}),
    };
  });
}

function handleAssignmentReadFailure(
  context: AssignmentContext,
  operation: AssignmentRead,
  failure: unknown,
): void {
  if (!isCurrentAssignmentRead(context, operation)) return;
  const error = safeRoleError(failure, 'network_error');
  updateAssignmentReadFailure(
    context,
    operation,
    error,
    operation.destination === 'refresh',
  );
}

async function finishAssignmentRead(
  context: AssignmentContext,
  operation: AssignmentRead,
  cursor: string | null,
): Promise<void> {
  const membershipId = context.membershipId;
  if (membershipId === null) return;
  try {
    const page = await context.adapter.readMemberRoles(
      context.serverId,
      membershipId,
      cursor,
      operation.controller.signal,
    );
    applyAssignmentPage(context, operation, cursor, membershipId, page);
  } catch (failure) {
    handleAssignmentReadFailure(context, operation, failure);
  } finally {
    if (context.activeRead.current === operation) {
      context.activeRead.current = undefined;
    }
  }
}

function beginAssignmentRead(
  context: AssignmentContext,
  sessionKey: string,
  cursor: string | null,
  destination: ReadDestination,
  minimumVersion?: string,
): AssignmentRead {
  const operation: AssignmentRead = {
    version: context.version,
    sessionKey,
    controller: new AbortController(),
    destination,
    minimumVersion,
  };
  context.activeRead.current = operation;
  context.update(context.version, (state) => ({
    ...state,
    loading: cursor === null,
    loadingMore: cursor !== null,
    complete: false,
    stale: cursor === null && state.loaded ? true : state.stale,
    error: undefined,
    ...(destination === 'refresh' ? { refreshError: undefined } : {}),
  }));
  return operation;
}

/** Install the active read before awaiting; duplicate pages are ignored and explicit replacement retires the prior request. */
async function loadAssignmentPage(
  context: AssignmentContext,
  cursor: string | null,
  replaceCurrent: boolean,
  destination: ReadDestination,
  minimumVersion?: string,
): Promise<void> {
  if (
    !isCurrentScope(context.scopeRef, context.version, context.mounted) ||
    context.membershipId === null
  ) {
    return;
  }
  const previous = context.activeRead.current;
  if (previous?.version === context.version && !replaceCurrent) return;
  if (previous) {
    previous.controller.abort();
    if (context.activeRead.current === previous)
      context.activeRead.current = undefined;
  }
  const sessionKey = context.scopeRef.current.sessionKey;
  if (!sessionKey || activeSessionKey() !== sessionKey) {
    context.update(context.version, (state) =>
      assignmentReadFailure(
        state,
        new RoleError('session_expired'),
        context.version,
        destination,
        true,
      ),
    );
    return;
  }
  const operation = beginAssignmentRead(
    context,
    sessionKey,
    cursor,
    destination,
    minimumVersion,
  );
  await finishAssignmentRead(context, operation, cursor);
}

function validChangeResult(
  value: unknown,
  serverId: string,
  membershipId: string,
  roleId: string,
  assigned: boolean,
): MemberRoleChangeResult | undefined {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !('serverId' in value) ||
    !('membershipId' in value) ||
    !('roleId' in value) ||
    !('assigned' in value) ||
    !('accessVersion' in value)
  ) {
    return undefined;
  }
  const result = value as MemberRoleChangeResult;
  if (
    !isCanonicalUuid(result.serverId) ||
    !isCanonicalUuid(result.membershipId) ||
    !isCanonicalUuid(result.roleId) ||
    result.serverId !== serverId ||
    result.membershipId !== membershipId ||
    result.roleId !== roleId ||
    result.assigned !== assigned ||
    !isAccessVersion(result.accessVersion)
  ) {
    return undefined;
  }
  return {
    serverId,
    membershipId,
    roleId,
    assigned,
    accessVersion: result.accessVersion,
  };
}

function safeMutationError(error: unknown): RoleError {
  if (
    error instanceof RoleError &&
    [
      'session_expired',
      'forbidden',
      'unavailable',
      'invalid_input',
      'service_unavailable',
      'cancelled',
    ].includes(error.code)
  ) {
    return new RoleError(error.code);
  }
  return new RoleError('assignment_uncertain');
}

function isDeniedMutation(error: RoleError): boolean {
  return (
    error.code === 'session_expired' ||
    error.code === 'forbidden' ||
    error.code === 'unavailable'
  );
}

function isCurrentMutation(
  context: AssignmentContext,
  operation: AssignmentMutation,
): boolean {
  return (
    context.activeMutation.current === operation &&
    context.scopeRef.current.version === operation.version &&
    !operation.controller.signal.aborted &&
    context.mounted.current &&
    activeSessionKey() === operation.sessionKey
  );
}

type LoadAssignmentPage = (
  cursor: string | null,
  replaceCurrent: boolean,
  destination: ReadDestination,
  minimumVersion?: string,
) => Promise<void>;

type PairMutationStart = Readonly<{
  operation: AssignmentMutation;
  minimumVersion?: string;
}>;

function markMutationPending(context: AssignmentContext): void {
  context.update(context.version, (state) => ({
    ...state,
    loading: false,
    loadingMore: false,
    complete: false,
    stale: true,
    nextCursor: null,
    visitedCursors: [],
    error: undefined,
    refreshError: undefined,
    busy: true,
    lastMutation: undefined,
    mutationError: undefined,
    uncertain: false,
  }));
}

/** Acquire the selected-member lock synchronously; all role pairs share it. Retire reads before dispatch so they cannot race a write. */
function beginPairMutation(
  context: AssignmentContext,
): PairMutationStart | undefined {
  if (
    !isCurrentScope(context.scopeRef, context.version, context.mounted) ||
    context.activeMutation.current ||
    context.membershipId === null
  ) {
    return;
  }
  const sessionKey = context.scopeRef.current.sessionKey;
  if (!sessionKey || activeSessionKey() !== sessionKey) {
    context.update(context.version, () =>
      emptyAssignmentState(context.version, new RoleError('session_expired')),
    );
    return undefined;
  }
  const pendingRead = context.activeRead.current;
  if (pendingRead) {
    pendingRead.controller.abort();
    if (context.activeRead.current === pendingRead)
      context.activeRead.current = undefined;
  }
  const previousState = context.state.current;
  const minimumVersion =
    previousState.version === context.version
      ? previousState.revisionFloor
      : undefined;
  const operation: AssignmentMutation = {
    version: context.version,
    sessionKey,
    controller: new AbortController(),
  };
  context.activeMutation.current = operation;
  markMutationPending(context);
  return { operation, minimumVersion };
}

async function performPairMutation(
  context: AssignmentContext,
  loadPage: LoadAssignmentPage,
  roleId: string,
  assigned: boolean,
): Promise<void> {
  const start = beginPairMutation(context);
  if (!start) return;
  await finishPairMutation(
    context,
    start.operation,
    loadPage,
    roleId,
    assigned,
    start.minimumVersion,
  );
}

async function dispatchPairMutation(
  context: AssignmentContext,
  operation: AssignmentMutation,
  membershipId: string,
  roleId: string,
  assigned: boolean,
): Promise<MemberRoleChangeResult> {
  if (assigned) {
    return context.adapter.assignRole(
      context.serverId,
      membershipId,
      roleId,
      operation.controller.signal,
    );
  }
  return context.adapter.removeRole(
    context.serverId,
    membershipId,
    roleId,
    operation.controller.signal,
  );
}

/** Save a valid commit acknowledgement before one first-page refresh; refresh failure is separate and never erases the commit. */
async function applyPairMutationSuccess(
  context: AssignmentContext,
  operation: AssignmentMutation,
  loadPage: LoadAssignmentPage,
  value: unknown,
  roleId: string,
  assigned: boolean,
  minimumVersion?: string,
): Promise<void> {
  const membershipId = context.membershipId;
  if (membershipId === null) return;
  const result = validChangeResult(
    value,
    context.serverId,
    membershipId,
    roleId,
    assigned,
  );
  if (
    !result ||
    (minimumVersion !== undefined &&
      compareAccessVersions(result.accessVersion, minimumVersion) < 0)
  ) {
    throw new RoleError('assignment_uncertain');
  }
  const revisionFloor = result.accessVersion;
  context.update(operation.version, (previous) => ({
    ...previous,
    loading: false,
    loadingMore: false,
    complete: false,
    stale: true,
    nextCursor: null,
    lastMutation: result,
    mutationError: undefined,
    uncertain: false,
    refreshError: undefined,
    revisionFloor,
  }));
  await loadPage(null, true, 'refresh', revisionFloor);
}

/** Reconcile uncertain dispatch once without replay; definitive access loss clears protected data and skips the read. */
async function handlePairMutationFailure(
  context: AssignmentContext,
  operation: AssignmentMutation,
  loadPage: LoadAssignmentPage,
  failure: unknown,
  minimumVersion?: string,
): Promise<void> {
  if (!isCurrentMutation(context, operation)) return;
  const error = safeMutationError(failure);
  context.update(operation.version, (previous) => {
    if (isDeniedMutation(error)) {
      return {
        ...emptyAssignmentState(operation.version),
        busy: true,
        mutationError: error,
        revisionFloor: previous.revisionFloor,
      };
    }
    return {
      ...previous,
      loading: false,
      loadingMore: false,
      complete: false,
      stale: true,
      nextCursor: null,
      lastMutation: undefined,
      mutationError: error,
      uncertain: error.code === 'assignment_uncertain',
    };
  });
  if (error.code === 'assignment_uncertain') {
    await loadPage(null, true, 'refresh', minimumVersion);
  }
}

function finishPairMutationState(
  context: AssignmentContext,
  operation: AssignmentMutation,
): void {
  if (context.activeMutation.current !== operation) return;
  context.activeMutation.current = undefined;
  context.update(operation.version, (previous) => ({
    ...previous,
    busy: false,
  }));
}

async function finishPairMutation(
  context: AssignmentContext,
  operation: AssignmentMutation,
  loadPage: LoadAssignmentPage,
  roleId: string,
  assigned: boolean,
  minimumVersion?: string,
): Promise<void> {
  const membershipId = context.membershipId;
  if (membershipId === null) return;
  try {
    const value = await dispatchPairMutation(
      context,
      operation,
      membershipId,
      roleId,
      assigned,
    );
    if (!isCurrentMutation(context, operation)) return;
    await applyPairMutationSuccess(
      context,
      operation,
      loadPage,
      value,
      roleId,
      assigned,
      minimumVersion,
    );
  } catch (failure) {
    await handlePairMutationFailure(
      context,
      operation,
      loadPage,
      failure,
      minimumVersion,
    );
  } finally {
    finishPairMutationState(context, operation);
  }
}

type AssignmentController = Readonly<{
  context: AssignmentContext;
  state: AssignmentState;
  loadPage: LoadAssignmentPage;
}>;

function useAssignmentController(
  serverId: string,
  membershipId: string | null,
  adapter: MemberRolesAdapter,
): AssignmentController {
  const scope = useMemberScope(serverId, membershipId, adapter);
  const { state, update } = useScopedState(
    scope.scopeRef,
    emptyAssignmentState,
  );
  const stateRef = useRef(state);
  stateRef.current = state;
  const activeRead = useRef<AssignmentRead | undefined>(undefined);
  const activeMutation = useRef<AssignmentMutation | undefined>(undefined);
  const mounted = useRef(false);
  const version = scope.version;
  const context: AssignmentContext = {
    version,
    serverId,
    membershipId,
    adapter,
    scopeRef: scope.scopeRef,
    activeRead,
    activeMutation,
    mounted,
    state: stateRef,
    update,
  };
  const loadPage = useCallback<LoadAssignmentPage>(
    (cursor, replaceCurrent, destination, minimumVersion) =>
      loadAssignmentPage(
        context,
        cursor,
        replaceCurrent,
        destination,
        minimumVersion,
      ),
    [adapter, membershipId, scope.scopeRef, serverId, update, version],
  );
  return { context, state, loadPage };
}

/** Abort and retire selected-member reads and mutations on cleanup so late results cannot repopulate state. */
function useAssignmentLifecycle(
  context: AssignmentContext,
  loadPage: LoadAssignmentPage,
): void {
  const { version, membershipId, activeRead, activeMutation, mounted, state } =
    context;
  useEffect(() => {
    mounted.current = true;
    if (membershipId !== null) {
      void loadPage(null, true, 'read', state.current.revisionFloor);
    }
    return () => {
      mounted.current = false;
      const read = activeRead.current;
      if (read?.version === version) {
        read.controller.abort();
        if (activeRead.current === read) activeRead.current = undefined;
      }
      const mutation = activeMutation.current;
      if (mutation?.version === version) {
        mutation.controller.abort();
        if (activeMutation.current === mutation)
          activeMutation.current = undefined;
      }
    };
  }, [
    activeMutation,
    activeRead,
    loadPage,
    membershipId,
    mounted,
    state,
    version,
  ]);
}

type AssignmentReadActions = Readonly<{
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
}>;

function useAssignmentReadActions(
  context: AssignmentContext,
  loadPage: LoadAssignmentPage,
): AssignmentReadActions {
  const { membershipId, activeMutation, state } = context;
  const refresh = useCallback(() => {
    if (membershipId === null || activeMutation.current)
      return Promise.resolve();
    const current = state.current;
    const destination =
      current.lastMutation || current.uncertain || current.revisionFloor
        ? 'refresh'
        : 'read';
    return loadPage(null, true, destination, current.revisionFloor);
  }, [loadPage, membershipId]);
  const loadMore = useCallback(() => {
    const current = state.current;
    if (
      membershipId === null ||
      activeMutation.current ||
      current.busy ||
      current.loading ||
      current.loadingMore ||
      current.nextCursor === null ||
      current.error?.code === 'invalid_cursor' ||
      current.error?.code === 'version_conflict'
    ) {
      return Promise.resolve();
    }
    return loadPage(current.nextCursor, false, 'read', current.revisionFloor);
  }, [loadPage, membershipId]);
  return { refresh, loadMore };
}

type AssignmentMutationActions = Readonly<{
  assignRole: (roleId: string) => Promise<void>;
  removeRole: (roleId: string) => Promise<void>;
}>;

function useAssignmentMutationActions(
  context: AssignmentContext,
  loadPage: LoadAssignmentPage,
): AssignmentMutationActions {
  const { adapter, membershipId, scopeRef, serverId, update, version } =
    context;
  const assignRole = useCallback(
    (roleId: string) => performPairMutation(context, loadPage, roleId, true),
    [adapter, loadPage, membershipId, scopeRef, serverId, update, version],
  );
  const removeRole = useCallback(
    (roleId: string) => performPairMutation(context, loadPage, roleId, false),
    [adapter, loadPage, membershipId, scopeRef, serverId, update, version],
  );
  return { assignRole, removeRole };
}

function assignmentHookResult(
  membershipId: string | null,
  state: AssignmentState,
  reads: AssignmentReadActions,
  mutations: AssignmentMutationActions,
) {
  return {
    membershipId,
    userId: state.userId,
    assignedRoleIds: state.assignedRoleIds,
    accessVersion: state.accessVersion,
    permissionPresentation: state.permissionPresentation,
    loaded: state.loaded,
    loading: state.loading,
    loadingMore: state.loadingMore,
    complete: state.complete,
    stale: state.stale,
    nextCursor: state.nextCursor,
    hasMore:
      state.nextCursor !== null &&
      !state.busy &&
      state.error?.code !== 'invalid_cursor' &&
      state.error?.code !== 'version_conflict',
    error: state.error,
    busy: state.busy,
    lastMutation: state.lastMutation,
    mutationError: state.mutationError,
    uncertain: state.uncertain,
    refreshError: state.refreshError,
    loadMore: reads.loadMore,
    refresh: reads.refresh,
    assignRole: mutations.assignRole,
    removeRole: mutations.removeRole,
  };
}

/** Observe explicit roles and Servers' presentation for one membership incarnation.
 * Scope follows server, member, adapter and logical login. Pair changes
 * serialize and reconcile once without local grant edits or uncertain replay.
 */
export function useMemberRoleAssignments(
  serverId: string,
  membershipId: string | null,
  adapter: MemberRolesAdapter,
) {
  const controller = useAssignmentController(serverId, membershipId, adapter);
  useAssignmentLifecycle(controller.context, controller.loadPage);
  const reads = useAssignmentReadActions(
    controller.context,
    controller.loadPage,
  );
  const mutations = useAssignmentMutationActions(
    controller.context,
    controller.loadPage,
  );
  useLiveMemberRoleAssignments(serverId, controller.state, reads.refresh);
  return assignmentHookResult(membershipId, controller.state, reads, mutations);
}
