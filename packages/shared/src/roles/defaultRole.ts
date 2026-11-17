import { useCallback, useEffect, useRef, useState } from 'react';
import { useLiveRefresh } from '../live/LiveGatewayProvider';
import {
  RoleError,
  type RolePage,
  type RolesAdapter,
  type ServerRole,
} from './roles';
import {
  activeSessionKey,
  mergeRolePage,
  safeRoleError,
  useRoleScope,
  type MutableRef,
  type RoleCatalogState,
  type ScopeRef,
  type ScopedUpdate,
} from './roleHookSupport';
type DefaultRoleState = Readonly<{
  version: number;
  roles: readonly ServerRole[];
  loaded: boolean;
  loading: boolean;
  loadingMore: boolean;
  nextCursor: string | null;
  accessVersion?: string;
  catalogError?: RoleError;
  defaultStatus: 'unresolved' | 'confirmed';
  defaultRole?: ServerRole;
  selectedRoleId: string | null;
  selectionError?: string;
  busy: boolean;
  selectedDefault?: ServerRole;
  error?: RoleError;
  refreshError?: RoleError;
  uncertain: boolean;
}>;

const selectionFeedback = 'Elegí un rol disponible de este servidor.';

function emptyDefaultRoleState(version: number): DefaultRoleState {
  return {
    version,
    roles: [],
    loaded: false,
    loading: true,
    loadingMore: false,
    nextCursor: null,
    defaultStatus: 'unresolved',
    selectedRoleId: null,
    busy: false,
    uncertain: false,
  };
}

/** Keep rendered state aligned with the current server scope while retaining a
 * synchronous ref for event guards. Updates from retired scopes are discarded.
 */
function useScopedDefaultRoleState(scopeRef: ScopeRef) {
  const version = scopeRef.current.version;
  const [stored, setStored] = useState<DefaultRoleState>(() =>
    emptyDefaultRoleState(version),
  );
  const state =
    stored.version === version ? stored : emptyDefaultRoleState(version);
  const stateRef = useRef(state);
  if (stateRef.current.version !== version) stateRef.current = state;
  const update = useCallback<ScopedUpdate<DefaultRoleState>>(
    (expectedVersion, change) => {
      if (scopeRef.current.version !== expectedVersion) return;
      const previous =
        stateRef.current.version === expectedVersion
          ? stateRef.current
          : emptyDefaultRoleState(expectedVersion);
      const next = change(previous);
      stateRef.current = next;
      setStored(next);
    },
    [scopeRef],
  );
  return { state, stateRef, update };
}

type DefaultReadOperation = Readonly<{
  version: number;
  sessionKey: string;
  controller: AbortController;
  uncertaintyProbe?: number;
  afterMutation: boolean;
  reconcileOnConflict: boolean;
}>;
type DefaultSelectionOperation = Readonly<{
  version: number;
  sessionKey: string;
  roleId: string;
  controller: AbortController;
}>;
type DefaultRoleContext = Readonly<{
  version: number;
  serverId: string;
  adapter: RolesAdapter;
  scopeRef: ScopeRef;
  read: MutableRef<DefaultReadOperation | undefined>;
  selection: MutableRef<DefaultSelectionOperation | undefined>;
  stateRef: MutableRef<DefaultRoleState>;
  update: ScopedUpdate<DefaultRoleState>;
  mounted: MutableRef<boolean>;
  uncertaintyProbe: MutableRef<number | undefined>;
  probeCounter: MutableRef<number>;
}>;

function isCurrentDefaultRead(
  context: DefaultRoleContext,
  operation: DefaultReadOperation,
): boolean {
  return (
    context.read.current === operation &&
    context.scopeRef.current.version === operation.version &&
    !operation.controller.signal.aborted &&
    activeSessionKey() === operation.sessionKey
  );
}

function currentDefaultMarker(roles: readonly ServerRole[], serverId: string) {
  const markers = new Map(
    roles
      .filter((role) => role.serverId === serverId && role.isDefault)
      .map((role) => [role.id, role]),
  );
  return {
    role: markers.size === 1 ? [...markers.values()][0] : undefined,
    conflict: markers.size > 1,
  };
}

function mergeDefaultCatalog(
  context: DefaultRoleContext,
  cursor: string | null,
  page: RolePage,
  version: number,
): RoleCatalogState {
  const previous = context.stateRef.current;
  const merged = mergeRolePage(
    {
      version: previous.version,
      roles: previous.roles,
      loaded: previous.loaded,
      loading: previous.loading,
      loadingMore: previous.loadingMore,
      accessVersion: previous.accessVersion,
      nextCursor: previous.nextCursor,
    },
    {
      roles: page.roles.filter((role) => role.serverId === context.serverId),
      accessVersion: page.accessVersion,
      nextCursor: page.nextCursor,
    },
    cursor,
    version,
  );
  if (merged.error) throw merged.error;
  return merged;
}

/** Merge the scoped page before deriving default authority. A unique marker may
 * clear uncertainty only when the page belongs to its explicit refresh probe;
 * conflicting markers request a bounded first-page reconciliation.
 */
function applyDefaultPage(
  context: DefaultRoleContext,
  operation: DefaultReadOperation,
  cursor: string | null,
  page: RolePage,
): boolean {
  const catalog = mergeDefaultCatalog(context, cursor, page, operation.version);
  const observed = currentDefaultMarker(catalog.roles, context.serverId);
  const clearsUncertainty =
    Boolean(observed.role) &&
    operation.uncertaintyProbe !== undefined &&
    context.uncertaintyProbe.current === operation.uncertaintyProbe;
  if (clearsUncertainty) context.uncertaintyProbe.current = undefined;
  if (
    !observed.role &&
    catalog.nextCursor === null &&
    operation.uncertaintyProbe === context.uncertaintyProbe.current
  ) {
    context.uncertaintyProbe.current = undefined;
  }
  context.update(operation.version, (state) => ({
    ...state,
    roles: catalog.roles,
    loaded: true,
    loading: false,
    loadingMore: false,
    nextCursor: catalog.nextCursor,
    accessVersion: catalog.accessVersion,
    catalogError: undefined,
    refreshError: undefined,
    defaultStatus: observed.role ? 'confirmed' : 'unresolved',
    defaultRole: observed.conflict ? undefined : observed.role,
    uncertain: clearsUncertainty ? false : state.uncertain,
    error: clearsUncertainty ? undefined : state.error,
  }));
  return observed.conflict;
}

/** Settle read status without mistaking a post-mutation refresh failure for a
 * failed selection; lost access clears the catalog and invalid cursors stop paging.
 */
function recordDefaultReadFailure(
  context: DefaultRoleContext,
  operation: DefaultReadOperation,
  failure: unknown,
): void {
  const error = safeRoleError(failure, 'network_error');
  if (context.uncertaintyProbe.current === operation.uncertaintyProbe) {
    context.uncertaintyProbe.current = undefined;
  }
  const accessLost =
    error.code === 'session_expired' ||
    error.code === 'forbidden' ||
    error.code === 'unavailable';
  context.update(operation.version, (state) => ({
    ...state,
    ...(accessLost
      ? {
          roles: [],
          loaded: false,
          nextCursor: null,
          accessVersion: undefined,
          defaultStatus: 'unresolved' as const,
          defaultRole: undefined,
          selectedRoleId: null,
          selectionError: undefined,
        }
      : {}),
    loading: false,
    loadingMore: false,
    nextCursor: accessLost
      ? null
      : error.code === 'invalid_cursor'
        ? null
        : state.nextCursor,
    catalogError: operation.afterMutation ? state.catalogError : error,
    refreshError: operation.afterMutation ? error : state.refreshError,
  }));
}

async function finishDefaultPage(
  context: DefaultRoleContext,
  operation: DefaultReadOperation,
  cursor: string | null,
): Promise<boolean> {
  try {
    const page = await context.adapter.list(
      context.serverId,
      cursor,
      operation.controller.signal,
    );
    return isCurrentDefaultRead(context, operation)
      ? applyDefaultPage(context, operation, cursor, page)
      : false;
  } catch (failure) {
    if (isCurrentDefaultRead(context, operation)) {
      recordDefaultReadFailure(context, operation, failure);
    }
    return false;
  } finally {
    if (context.read.current === operation) context.read.current = undefined;
  }
}

/** Give each read ownership of its scope, session and abort signal. Replacing a
 * read retires it before publishing the spinner for the new page.
 */
function beginDefaultRead(
  context: DefaultRoleContext,
  cursor: string | null,
  replaceCurrent: boolean,
  uncertaintyProbe: number | undefined,
  afterMutation: boolean,
  reconcileOnConflict: boolean,
): DefaultReadOperation | undefined {
  if (!context.mounted.current) return;
  if (context.scopeRef.current.version !== context.version) return;
  const previous = context.read.current;
  if (previous?.version === context.version && !replaceCurrent) return;
  if (previous) {
    previous.controller.abort();
    if (context.read.current === previous) context.read.current = undefined;
  }
  const currentSessionKey = context.scopeRef.current.sessionKey;
  if (!currentSessionKey || activeSessionKey() !== currentSessionKey) {
    context.update(context.version, (state) => ({
      ...state,
      loading: false,
      loadingMore: false,
      catalogError: new RoleError('session_expired'),
    }));
    return;
  }
  const operation: DefaultReadOperation = {
    version: context.version,
    sessionKey: currentSessionKey,
    controller: new AbortController(),
    uncertaintyProbe,
    afterMutation,
    reconcileOnConflict,
  };
  context.read.current = operation;
  context.update(context.version, (state) => ({
    ...state,
    loading: cursor === null,
    loadingMore: cursor !== null,
    catalogError: undefined,
    ...(afterMutation ? { refreshError: undefined } : {}),
    ...(afterMutation
      ? { defaultStatus: 'unresolved' as const, defaultRole: undefined }
      : {}),
  }));
  return operation;
}

/** Run one catalog read and allow only one extra first-page pass when markers
 * conflict, so a stale multi-page view cannot cause an unbounded loop.
 */
async function loadDefaultPage(
  context: DefaultRoleContext,
  cursor: string | null,
  replaceCurrent: boolean,
  uncertaintyProbe?: number,
  afterMutation = false,
  reconcileOnConflict = true,
): Promise<void> {
  const operation = beginDefaultRead(
    context,
    cursor,
    replaceCurrent,
    uncertaintyProbe,
    afterMutation,
    reconcileOnConflict,
  );
  if (!operation) return;
  const conflict = await finishDefaultPage(context, operation, cursor);
  if (conflict && operation.reconcileOnConflict && context.mounted.current) {
    await loadDefaultPage(
      context,
      null,
      true,
      operation.uncertaintyProbe,
      operation.afterMutation,
      false,
    );
  }
}

function isCurrentDefaultSelection(
  context: DefaultRoleContext,
  operation: DefaultSelectionOperation,
): boolean {
  return (
    context.selection.current === operation &&
    context.mounted.current &&
    context.scopeRef.current.version === operation.version &&
    !operation.controller.signal.aborted &&
    activeSessionKey() === operation.sessionKey
  );
}

function selectedDefaultCandidate(
  context: DefaultRoleContext,
): ServerRole | undefined {
  const state = context.stateRef.current;
  if (state.uncertain) return;
  const candidate = state.roles.find(
    (role) =>
      role.id === state.selectedRoleId && role.serverId === context.serverId,
  );
  if (!candidate) {
    context.update(context.version, (current) => ({
      ...current,
      selectionError: selectionFeedback,
    }));
  }
  return candidate;
}

/** Select only a role present in this server's loaded catalog and serialize
 * mutations per scope. Retire the catalog read and its loading flags together;
 * aborting the read cannot roll back a mutation already accepted by Servers.
 */
function prepareDefaultSelection(
  context: DefaultRoleContext,
): DefaultSelectionOperation | undefined {
  const { version, selection, scopeRef, update } = context;
  if (!context.mounted.current || scopeRef.current.version !== version) return;
  const previous = selection.current;
  if (previous?.version === version) return;
  if (previous) {
    previous.controller.abort();
    if (selection.current === previous) selection.current = undefined;
  }
  const candidate = selectedDefaultCandidate(context);
  if (!candidate) return;
  const currentSessionKey = scopeRef.current.sessionKey;
  if (!currentSessionKey || activeSessionKey() !== currentSessionKey) {
    update(version, (current) => ({
      ...current,
      error: new RoleError('session_expired'),
    }));
    return;
  }
  context.read.current?.controller.abort();
  context.read.current = undefined;
  context.uncertaintyProbe.current = undefined;
  const operation: DefaultSelectionOperation = {
    version,
    sessionKey: currentSessionKey,
    roleId: candidate.id,
    controller: new AbortController(),
  };
  selection.current = operation;
  update(version, (current) => ({
    ...current,
    selectionError: undefined,
    loading: false,
    loadingMore: false,
    busy: true,
    error: undefined,
    refreshError: undefined,
  }));
  return operation;
}

function safeDefaultSelectionError(failure: unknown): RoleError {
  const error = safeRoleError(failure, 'default_selection_uncertain');
  const definitive = [
    'session_expired',
    'forbidden',
    'unavailable',
    'invalid_selection',
    'service_unavailable',
    'cancelled',
  ];
  return definitive.includes(error.code)
    ? error
    : new RoleError('default_selection_uncertain');
}

/** Keep failure feedback safe and distinguish denial from an unknown commit.
 * Uncertainty blocks resubmission until an explicit fresh read reconciles it.
 */
function recordDefaultSelectionFailure(
  context: DefaultRoleContext,
  operation: DefaultSelectionOperation,
  failure: unknown,
): void {
  if (!isCurrentDefaultSelection(context, operation)) return;
  const error = safeDefaultSelectionError(failure);
  const uncertain = error.code === 'default_selection_uncertain';
  if (uncertain) context.uncertaintyProbe.current = undefined;
  context.update(operation.version, (state) => ({
    ...state,
    busy: false,
    error,
    uncertain,
    ...(uncertain
      ? {
          defaultStatus: 'unresolved' as const,
          defaultRole: undefined,
          nextCursor: null,
          accessVersion: undefined,
        }
      : {}),
  }));
}

async function performDefaultSelection(
  context: DefaultRoleContext,
  operation: DefaultSelectionOperation,
  loadPage: (
    cursor: string | null,
    replaceCurrent: boolean,
    probe?: number,
    afterMutation?: boolean,
  ) => Promise<void>,
): Promise<void> {
  try {
    const role = await context.adapter.selectDefault(
      context.serverId,
      { roleId: operation.roleId },
      operation.controller.signal,
    );
    if (!isCurrentDefaultSelection(context, operation)) return;
    if (
      role.id !== operation.roleId ||
      role.serverId !== context.serverId ||
      !role.isDefault
    ) {
      recordDefaultSelectionFailure(
        context,
        operation,
        new RoleError('default_selection_uncertain'),
      );
      return;
    }
    await acknowledgeDefaultSelection(context, operation, role, loadPage);
  } catch (failure) {
    recordDefaultSelectionFailure(context, operation, failure);
  } finally {
    if (context.selection.current === operation) {
      const current = isCurrentDefaultSelection(context, operation);
      context.selection.current = undefined;
      if (current) {
        context.update(operation.version, (state) =>
          state.busy ? { ...state, busy: false } : state,
        );
      }
    }
  }
}

/** Record the validated acknowledgement separately from the catalog; only a
 * subsequent read can confirm which default marker the refreshed view observes.
 */
async function acknowledgeDefaultSelection(
  context: DefaultRoleContext,
  operation: DefaultSelectionOperation,
  role: ServerRole,
  loadPage: (
    cursor: string | null,
    replaceCurrent: boolean,
    probe?: number,
    afterMutation?: boolean,
  ) => Promise<void>,
): Promise<void> {
  context.selection.current = undefined;
  context.update(operation.version, (state) => ({
    ...state,
    busy: false,
    selectedDefault: role,
    error: undefined,
    refreshError: undefined,
    uncertain: false,
    defaultStatus: 'unresolved',
    defaultRole: undefined,
    nextCursor: null,
    accessVersion: undefined,
  }));
  await loadPage(null, true, undefined, true);
}

/** Start an explicit first-page read. Only this deliberate probe can clear an
 * uncertain selection, and only after it observes one unambiguous marker.
 */
function refreshDefaultRoles(
  context: DefaultRoleContext,
  loadPage: (
    cursor: string | null,
    replaceCurrent: boolean,
    probe?: number,
    afterMutation?: boolean,
  ) => Promise<void>,
): Promise<void> {
  if (!context.mounted.current) return Promise.resolve();
  const state = context.stateRef.current;
  const probe = state.uncertain ? ++context.probeCounter.current : undefined;
  if (probe !== undefined) context.uncertaintyProbe.current = probe;
  return loadPage(null, true, probe, Boolean(state.selectedDefault));
}

function loadMoreDefaultRoles(
  context: DefaultRoleContext,
  loadPage: (
    cursor: string | null,
    replaceCurrent: boolean,
    probe?: number,
    afterMutation?: boolean,
  ) => Promise<void>,
): Promise<void> {
  const state = context.stateRef.current;
  if (
    !context.mounted.current ||
    state.loading ||
    state.loadingMore ||
    state.catalogError?.code === 'invalid_cursor' ||
    state.nextCursor === null
  ) {
    return Promise.resolve();
  }
  return loadPage(
    state.nextCursor,
    false,
    context.uncertaintyProbe.current,
    Boolean(state.selectedDefault),
  );
}

function useDefaultRoleActions(
  context: DefaultRoleContext,
  loadPage: (
    cursor: string | null,
    replaceCurrent: boolean,
    probe?: number,
    afterMutation?: boolean,
  ) => Promise<void>,
) {
  const setSelectedRoleId = useCallback(
    (roleId: string | null) => {
      if (!context.mounted.current) return;
      context.update(context.version, (state) => ({
        ...state,
        selectedRoleId: roleId,
        selectionError: undefined,
      }));
    },
    [context],
  );
  const refresh = useCallback(
    () => refreshDefaultRoles(context, loadPage),
    [context, loadPage],
  );
  const loadMore = useCallback(
    () => loadMoreDefaultRoles(context, loadPage),
    [context, loadPage],
  );
  const submit = useCallback(async () => {
    const operation = prepareDefaultSelection(context);
    if (operation) await performDefaultSelection(context, operation, loadPage);
  }, [context, loadPage]);
  return { setSelectedRoleId, refresh, loadMore, submit };
}

type DefaultContextRef = MutableRef<DefaultRoleContext>;
type DefaultPageLoader = (
  cursor: string | null,
  replaceCurrent: boolean,
  probe?: number,
  afterMutation?: boolean,
) => Promise<void>;

function useDefaultRolePageLoader(
  contextRef: DefaultContextRef,
  version: number,
): DefaultPageLoader {
  return useCallback(
    (cursor, replaceCurrent, probe, afterMutation = false) =>
      loadDefaultPage(
        contextRef.current,
        cursor,
        replaceCurrent,
        probe,
        afterMutation,
      ),
    [version],
  );
}

/** Bind requests to this hook scope and retire them on cleanup. Cancellation
 * suppresses stale UI updates but cannot undo a server-side selection commit.
 */
function useDefaultRoleLifecycle(
  contextRef: DefaultContextRef,
  version: number,
  loadPage: DefaultPageLoader,
): void {
  useEffect(() => {
    const current = contextRef.current;
    current.mounted.current = true;
    if (current.read.current?.version !== version) {
      void loadPage(null, true);
    }
    return () => {
      current.mounted.current = false;
      const oldRead = current.read.current;
      if (oldRead?.version === version) {
        oldRead.controller.abort();
        if (current.read.current === oldRead) current.read.current = undefined;
      }
      const oldSelection = current.selection.current;
      if (oldSelection?.version === version) {
        oldSelection.controller.abort();
        if (current.selection.current === oldSelection) {
          current.selection.current = undefined;
        }
      }
      current.uncertaintyProbe.current = undefined;
    };
  }, [loadPage, version]);
}

/** Share the bounded role catalog with a default-role setting. Servers remains
 * the authorization authority; pages are independent reads, so conflicting
 * default markers cause a first-page reconciliation. A lost response after
 * selection is uncertain because cancellation cannot undo a Servers commit;
 * only an explicit fresh read that sees one marker clears that guard.
 */
/** Role changes that can alter the default marker or the list it is chosen from. */
const DEFAULT_ROLE_EVENTS: readonly string[] = [
  'server.default_role.selected',
  'server.role.created',
  'server.role.updated',
  'server.role.deleted',
  'server.role.reordered',
];

export function useDefaultRole(serverId: string, adapter: RolesAdapter) {
  const scope = useRoleScope(serverId, adapter);
  const { state, stateRef, update } = useScopedDefaultRoleState(scope.scopeRef);
  const read = useRef<DefaultReadOperation | undefined>(undefined);
  const selection = useRef<DefaultSelectionOperation | undefined>(undefined);
  const mounted = useRef(false);
  const uncertaintyProbe = useRef<number | undefined>(undefined);
  const probeCounter = useRef(0);
  const version = scope.version;
  const context: DefaultRoleContext = {
    version,
    serverId,
    adapter,
    scopeRef: scope.scopeRef,
    read,
    selection,
    stateRef,
    update,
    mounted,
    uncertaintyProbe,
    probeCounter,
  };
  const contextRef = useRef(context);
  contextRef.current = context;
  const loadPage = useDefaultRolePageLoader(contextRef, version);
  useDefaultRoleLifecycle(contextRef, version, loadPage);
  const actions = useDefaultRoleActions(context, loadPage);
  // Another member changed the default or the role list: read it again. A save
  // in flight, or one whose outcome is unknown, is left alone, because the next
  // read after it is the probe that decides what was actually saved.
  useLiveRefresh(
    DEFAULT_ROLE_EVENTS,
    () => {
      if (!state.busy && !state.uncertain && !state.loading)
        void actions.refresh();
    },
    serverId,
  );
  return {
    roles: state.roles,
    accessVersion: state.accessVersion,
    loaded: state.loaded,
    loading: state.loading,
    loadingMore: state.loadingMore,
    nextCursor: state.nextCursor,
    hasMore:
      state.nextCursor !== null &&
      state.catalogError?.code !== 'invalid_cursor',
    catalogError: state.catalogError,
    defaultStatus: state.defaultStatus,
    defaultRole: state.defaultRole,
    selectedRoleId: state.selectedRoleId,
    selectionError: state.selectionError,
    busy: state.busy,
    selectedDefault: state.selectedDefault,
    error: state.error,
    refreshError: state.refreshError,
    uncertain: state.uncertain,
    ...actions,
  };
}
