import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  getActiveSession,
  getSessionState,
  subscribeToSession,
} from '../auth/activeSession';
import {
  RoleError,
  validateRoleName,
  type CreateRoleInput,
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
type ScopeRef = Readonly<{ current: Scope }>;
type MutableRef<T> = { current: T };

function sessionKey(identity: { userId: string; sessionId: string }): string {
  return `${identity.userId}\u0000${identity.sessionId}`;
}

function activeSessionKey(): string | null {
  const session = getActiveSession();
  return session ? sessionKey(session.identity) : null;
}

/** A scope follows the logical login rather than its rotating access token.
 * Token renewal rerenders subscribers but leaves requests, drafts, and catalog
 * pages intact; a different login, server, or adapter gets a fresh owner.
 */
function useRoleScope(serverId: string, adapter: RolesAdapter) {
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

function safeRoleError(error: unknown, fallback: RoleError['code']): RoleError {
  return error instanceof RoleError
    ? new RoleError(error.code)
    : new RoleError(fallback);
}

function compareRoles(left: ServerRole, right: ServerRole): number {
  if (left.hierarchyPosition !== right.hierarchyPosition) {
    return left.hierarchyPosition - right.hierarchyPosition;
  }
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

type VersionedState = Readonly<{ version: number }>;
type StateChange<T extends VersionedState> = (current: T) => T;
type ScopedUpdate<T extends VersionedState> = (
  version: number,
  change: StateChange<T>,
) => void;

function useScopedState<T extends VersionedState>(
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

type CatalogState = Readonly<{
  version: number;
  roles: readonly ServerRole[];
  loaded: boolean;
  loading: boolean;
  loadingMore: boolean;
  nextCursor: string | null;
  error?: RoleError;
}>;

function emptyCatalog(version: number): CatalogState {
  return {
    version,
    roles: [],
    loaded: false,
    loading: true,
    loadingMore: false,
    nextCursor: null,
  };
}

function mergeRolePage(
  current: CatalogState,
  page: RolePage,
  cursor: string | null,
  version: number,
): CatalogState {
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

function catalogFailure(
  previous: CatalogState,
  error: RoleError,
  version: number,
): CatalogState {
  if (
    error.code === 'session_expired' ||
    error.code === 'forbidden' ||
    error.code === 'unavailable'
  ) {
    return { ...emptyCatalog(version), loading: false, error };
  }
  return {
    ...previous,
    loading: false,
    loadingMore: false,
    nextCursor: error.code === 'invalid_cursor' ? null : previous.nextCursor,
    error,
  };
}

type ReadOperation = Readonly<{
  version: number;
  sessionKey: string;
  controller: AbortController;
}>;
type CatalogContext = Readonly<{
  version: number;
  serverId: string;
  adapter: RolesAdapter;
  scopeRef: ScopeRef;
  active: MutableRef<ReadOperation | undefined>;
  update: ScopedUpdate<CatalogState>;
}>;

function isCurrentRead(context: CatalogContext, operation: ReadOperation) {
  return (
    context.active.current === operation &&
    context.scopeRef.current.version === operation.version &&
    !operation.controller.signal.aborted &&
    activeSessionKey() === operation.sessionKey
  );
}

async function finishCatalogPage(
  context: CatalogContext,
  operation: ReadOperation,
  cursor: string | null,
): Promise<void> {
  try {
    const page = await context.adapter.list(
      context.serverId,
      cursor,
      operation.controller.signal,
    );
    if (isCurrentRead(context, operation)) {
      context.update(operation.version, (previous) =>
        mergeRolePage(previous, page, cursor, operation.version),
      );
    }
  } catch (failure) {
    if (isCurrentRead(context, operation)) {
      context.update(operation.version, (previous) =>
        catalogFailure(
          previous,
          safeRoleError(failure, 'network_error'),
          operation.version,
        ),
      );
    }
  } finally {
    if (context.active.current === operation) {
      const stillCurrent = isCurrentRead(context, operation);
      context.active.current = undefined;
      if (stillCurrent) {
        context.update(operation.version, (previous) => ({
          ...previous,
          loading: false,
          loadingMore: false,
        }));
      }
    }
  }
}

async function loadCatalogPage(
  context: CatalogContext,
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
  const currentSessionKey = context.scopeRef.current.sessionKey;
  if (!currentSessionKey || activeSessionKey() !== currentSessionKey) {
    context.update(context.version, (state) =>
      catalogFailure(state, new RoleError('session_expired'), context.version),
    );
    return;
  }
  const operation: ReadOperation = {
    version: context.version,
    sessionKey: currentSessionKey,
    controller: new AbortController(),
  };
  context.active.current = operation;
  context.update(context.version, (state) => ({
    ...state,
    loading: cursor === null,
    loadingMore: cursor !== null,
    error: undefined,
  }));
  await finishCatalogPage(context, operation, cursor);
}

function useCatalogLifecycle(
  version: number,
  loadPage: (cursor: string | null, replaceCurrent: boolean) => Promise<void>,
  active: MutableRef<ReadOperation | undefined>,
): void {
  useEffect(() => {
    if (active.current?.version !== version) void loadPage(null, true);
    return () => {
      const operation = active.current;
      if (operation?.version === version) {
        operation.controller.abort();
        if (active.current === operation) active.current = undefined;
      }
    };
  }, [active, loadPage, version]);
}

function useCatalogActions(
  loadPage: (cursor: string | null, replaceCurrent: boolean) => Promise<void>,
  state: CatalogState,
) {
  const refresh = useCallback(() => loadPage(null, true), [loadPage]);
  const loadMore = useCallback(() => {
    if (
      state.loading ||
      state.loadingMore ||
      state.error?.code === 'invalid_cursor' ||
      state.nextCursor === null
    ) {
      return Promise.resolve();
    }
    return loadPage(state.nextCursor, false);
  }, [loadPage, state]);
  return {
    refresh,
    loadMore,
    hasMore:
      state.nextCursor !== null && state.error?.code !== 'invalid_cursor',
  };
}

/** Own one bounded catalog page at a time. A continuation failure preserves
 * authorized rows for retry, while a lost session, server, or permission clears
 * them. A stale cursor stops paging until the consumer explicitly refreshes the
 * first page; the hook never turns one action into a fetch-all loop.
 */
export function useRoleCatalog(serverId: string, adapter: RolesAdapter) {
  const scope = useRoleScope(serverId, adapter);
  const { state, update } = useScopedState(scope.scopeRef, emptyCatalog);
  const active = useRef<ReadOperation | undefined>(undefined);
  const version = scope.version;
  const loadPage = useCallback(
    (cursor: string | null, replaceCurrent: boolean) =>
      loadCatalogPage(
        {
          version,
          serverId,
          adapter,
          scopeRef: scope.scopeRef,
          active,
          update,
        },
        cursor,
        replaceCurrent,
      ),
    [adapter, scope.scopeRef, update, version, serverId],
  );
  useCatalogLifecycle(version, loadPage, active);
  const actions = useCatalogActions(loadPage, state);
  return {
    roles: state.roles,
    loaded: state.loaded,
    loading: state.loading,
    loadingMore: state.loadingMore,
    nextCursor: state.nextCursor,
    error: state.error,
    ...actions,
  };
}

type CreateState = Readonly<{
  version: number;
  name: string;
  nameError?: string;
  busy: boolean;
  created?: ServerRole;
  error?: RoleError;
  refreshError?: RoleError;
  uncertain: boolean;
  acknowledged: boolean;
}>;

function emptyCreateState(version: number): CreateState {
  return {
    version,
    name: '',
    busy: false,
    uncertain: false,
    acknowledged: false,
  };
}

type CreateOperation = Readonly<{
  version: number;
  sessionKey: string;
  controller: AbortController;
  uncertainBefore: boolean;
}>;
type PreparedCreate = Readonly<{
  operation: CreateOperation;
  input: CreateRoleInput;
}>;
type CreateContext = Readonly<{
  version: number;
  serverId: string;
  adapter: RolesAdapter;
  scopeRef: ScopeRef;
  active: MutableRef<CreateOperation | undefined>;
  successfulVersion: MutableRef<number | undefined>;
  callback: MutableRef<
    ((role: ServerRole) => void | Promise<void>) | undefined
  >;
  state: CreateState;
  update: ScopedUpdate<CreateState>;
}>;

function prepareRoleCreate(context: CreateContext): PreparedCreate | undefined {
  const { version, active, scopeRef, state, successfulVersion, update } =
    context;
  if (scopeRef.current.version !== version) return undefined;
  const previous = active.current;
  if (previous?.version === version) return undefined;
  if (previous) {
    previous.controller.abort();
    if (active.current === previous) active.current = undefined;
  }
  if (
    successfulVersion.current === version ||
    (state.uncertain && !state.acknowledged)
  ) {
    return undefined;
  }
  const validation = validateRoleName(state.name);
  if (!validation.input) {
    update(version, (current) => ({
      ...current,
      nameError: validation.nameError,
    }));
    return undefined;
  }
  const currentSessionKey = scopeRef.current.sessionKey;
  if (!currentSessionKey || activeSessionKey() !== currentSessionKey) {
    update(version, (current) => ({
      ...current,
      error: new RoleError('session_expired'),
      busy: false,
    }));
    return undefined;
  }
  const operation: CreateOperation = {
    version,
    sessionKey: currentSessionKey,
    controller: new AbortController(),
    uncertainBefore: state.uncertain,
  };
  active.current = operation;
  update(version, (current) => ({
    ...current,
    nameError: undefined,
    busy: true,
    error: undefined,
    refreshError: undefined,
    acknowledged: false,
  }));
  return { operation, input: validation.input };
}

function isCurrentCreate(context: CreateContext, operation: CreateOperation) {
  return (
    context.active.current === operation &&
    context.scopeRef.current.version === operation.version &&
    !operation.controller.signal.aborted &&
    activeSessionKey() === operation.sessionKey
  );
}

async function performRoleCreate(
  context: CreateContext,
  prepared: PreparedCreate,
): Promise<void> {
  const { operation, input } = prepared;
  try {
    const role = await context.adapter.create(
      context.serverId,
      input,
      operation.controller.signal,
    );
    if (!isCurrentCreate(context, operation)) return;
    context.successfulVersion.current = operation.version;
    context.update(operation.version, (state) => ({
      ...state,
      busy: false,
      created: role,
      error: undefined,
      refreshError: undefined,
      nameError: undefined,
      uncertain: false,
      acknowledged: false,
    }));
    await notifyCreated(context, operation, role);
  } catch (failure) {
    recordRoleCreateFailure(context, operation, failure);
  } finally {
    if (context.active.current === operation) {
      const stillCurrent = isCurrentCreate(context, operation);
      context.active.current = undefined;
      if (stillCurrent) {
        context.update(operation.version, (state) =>
          state.busy ? { ...state, busy: false } : state,
        );
      }
    }
  }
}

function recordRoleCreateFailure(
  context: CreateContext,
  operation: CreateOperation,
  failure: unknown,
): void {
  if (!isCurrentCreate(context, operation)) return;
  const error = safeRoleError(failure, 'creation_uncertain');
  context.update(operation.version, (state) => ({
    ...state,
    busy: false,
    error,
    uncertain: error.code === 'creation_uncertain' || operation.uncertainBefore,
    acknowledged: false,
  }));
}

/** Isolate catalog/callback failure from the committed create outcome. A
 * rejected refresh must never turn an authoritative 201 into a replayable POST.
 */
async function notifyCreated(
  context: CreateContext,
  operation: CreateOperation,
  role: ServerRole,
): Promise<void> {
  try {
    await context.callback.current?.(role);
  } catch (failure) {
    if (isCurrentCreate(context, operation)) {
      context.update(operation.version, (state) => ({
        ...state,
        refreshError: safeRoleError(failure, 'unexpected_response'),
      }));
    }
  }
}

function resetRoleCreate(context: CreateContext): void {
  const { version, active, successfulVersion, update } = context;
  const operation = active.current;
  if (operation?.version === version && successfulVersion.current !== version) {
    return;
  }
  if (operation?.version === version) {
    operation.controller.abort();
    if (active.current === operation) active.current = undefined;
  }
  if (successfulVersion.current === version)
    successfulVersion.current = undefined;
  update(version, (current) => ({
    ...emptyCreateState(version),
    uncertain: current.uncertain,
    acknowledged: current.uncertain && current.acknowledged,
  }));
}

function useRoleCreateActions(context: CreateContext) {
  const { version, update } = context;
  const setName = useCallback(
    (name: string) =>
      update(version, (state) => ({ ...state, name, nameError: undefined })),
    [update, version],
  );
  const setAcknowledged = useCallback(
    (acknowledged: boolean) =>
      update(version, (state) =>
        state.uncertain && !state.busy && !state.created
          ? { ...state, acknowledged }
          : state,
      ),
    [update, version],
  );
  const reset = useCallback(() => resetRoleCreate(context), [context]);
  const submit = useCallback(async (): Promise<void> => {
    const prepared = prepareRoleCreate(context);
    if (prepared) await performRoleCreate(context, prepared);
  }, [context]);
  return { setName, setAcknowledged, reset, submit };
}

/** Keep name validation and the synchronous submit lock in shared state so both
 * platforms send the same normalized command. A successful POST stays locked
 * until reset even if a list refresh fails. Because Servers accepts equal names
 * and supplies no idempotency key, an uncertain response blocks another POST
 * until the person explicitly accepts that it may create an additional role.
 * Replacing the server, adapter, login, or mounted owner aborts and retires the
 * old operation; renewing a token for the same login does not.
 */
export function useCreateRole(
  serverId: string,
  adapter: RolesAdapter,
  onCreated?: (role: ServerRole) => void | Promise<void>,
) {
  const scope = useRoleScope(serverId, adapter);
  const { state, update } = useScopedState(scope.scopeRef, emptyCreateState);
  const active = useRef<CreateOperation | undefined>(undefined);
  const successfulVersion = useRef<number | undefined>(undefined);
  const callback = useRef(onCreated);
  callback.current = onCreated;
  const version = scope.version;
  useEffect(() => {
    if (successfulVersion.current !== version)
      successfulVersion.current = undefined;
    return () => {
      const operation = active.current;
      if (operation?.version === version) {
        operation.controller.abort();
        if (active.current === operation) active.current = undefined;
      }
    };
  }, [version]);

  const context: CreateContext = {
    version,
    serverId,
    adapter,
    scopeRef: scope.scopeRef,
    active,
    successfulVersion,
    callback,
    state,
    update,
  };
  const actions = useRoleCreateActions(context);
  return {
    name: state.name,
    nameError: state.nameError,
    busy: state.busy,
    created: state.created,
    error: state.error,
    refreshError: state.refreshError,
    uncertain: state.uncertain,
    acknowledged: state.acknowledged,
    ...actions,
  };
}

type DeleteState = Readonly<{
  version: number;
  busy: boolean;
  deleted?: ServerRole;
  error?: RoleError;
  refreshError?: RoleError;
  uncertain: boolean;
  acknowledged: boolean;
}>;

function emptyDeleteState(version: number): DeleteState {
  return { version, busy: false, uncertain: false, acknowledged: false };
}

type DeleteOperation = Readonly<{
  version: number;
  sessionKey: string;
  controller: AbortController;
  uncertainBefore: boolean;
  target: ServerRole;
}>;
type DeleteContext = Readonly<{
  version: number;
  serverId: string;
  adapter: RolesAdapter;
  scopeRef: ScopeRef;
  active: MutableRef<DeleteOperation | undefined>;
  successfulVersion: MutableRef<number | undefined>;
  callback: MutableRef<
    ((target: ServerRole) => void | Promise<void>) | undefined
  >;
  stateRef: MutableRef<DeleteState>;
  update: ScopedUpdate<DeleteState>;
  mounted: MutableRef<boolean>;
}>;
/** Retained submits need current ref state; render snapshots can be stale.
 * Scope changes reset it; synchronous advance consumes acknowledgement before
 * React queues state; mount/version guards keep retired updates from changing intent. */
function useDeleteState(scopeRef: ScopeRef) {
  const scoped = useScopedState(scopeRef, emptyDeleteState);
  const { state, update: scopedUpdate } = scoped;
  const stateRef = useRef(state);
  const mounted = useRef(false);
  if (stateRef.current.version !== state.version) stateRef.current = state;
  const update = useCallback<ScopedUpdate<DeleteState>>(
    (expectedVersion, change) => {
      if (!mounted.current || scopeRef.current.version !== expectedVersion)
        return;
      const next = change(stateRef.current);
      stateRef.current = next;
      scopedUpdate(expectedVersion, () => next);
    },
    [scopeRef, scopedUpdate],
  );
  return { state, stateRef, update, mounted };
}
const deleteErrorCodes: ReadonlySet<RoleError['code']> = new Set([
  'session_expired',
  'forbidden',
  'unavailable',
  'invalid_input',
  'service_unavailable',
  'default_role',
  'version_conflict',
  'deletion_uncertain',
  'cancelled',
]);

/** Preserve only safe, classified deletion results; an unknown adapter failure
 * cannot prove that the dispatched command failed to commit.
 */
function safeDeleteError(error: unknown): RoleError {
  const safe = safeRoleError(error, 'deletion_uncertain');
  return deleteErrorCodes.has(safe.code)
    ? safe
    : new RoleError('deletion_uncertain');
}

function rejectDeleteTarget(context: DeleteContext, role: ServerRole): boolean {
  const code =
    role.serverId !== context.serverId
      ? 'invalid_input'
      : role.isDefault
        ? 'default_role'
        : undefined;
  if (!code) return false;
  context.update(context.version, (state) => ({
    ...state,
    deleted: undefined,
    error: new RoleError(code),
    refreshError: undefined,
  }));
  return true;
}

function retireStaleDelete(context: DeleteContext): void {
  const previous = context.active.current;
  if (previous && previous.version !== context.version) {
    previous.controller.abort();
    if (context.active.current === previous) context.active.current = undefined;
  }
}

/** Validate the selected role before dispatch and install the ref lock before
 * React commits state. Consume an uncertainty acknowledgement only when a valid
 * intentional attempt actually starts.
 */
function prepareRoleDelete(
  context: DeleteContext,
  role: ServerRole,
): DeleteOperation | undefined {
  const { version, active, scopeRef, successfulVersion, update } = context;
  if (!context.mounted.current) return undefined;
  if (scopeRef.current.version !== version) return undefined;
  if (active.current?.version === version) return undefined;
  retireStaleDelete(context);
  if (
    successfulVersion.current === version ||
    rejectDeleteTarget(context, role)
  )
    return undefined;
  const currentSessionKey = scopeRef.current.sessionKey;
  if (!currentSessionKey || activeSessionKey() !== currentSessionKey) {
    update(version, (current) => ({
      ...current,
      error: new RoleError('session_expired'),
    }));
    return undefined;
  }
  const state = context.stateRef.current;
  if (state.uncertain && !state.acknowledged) return undefined;
  const target: ServerRole = { ...role, permissions: [...role.permissions] };
  const operation: DeleteOperation = {
    version,
    sessionKey: currentSessionKey,
    controller: new AbortController(),
    uncertainBefore: state.uncertain,
    target,
  };
  active.current = operation;
  update(version, (current) => ({
    ...current,
    busy: true,
    deleted: undefined,
    error: undefined,
    refreshError: undefined,
    acknowledged: false,
  }));
  return operation;
}

/** A result belongs to this logical owner only while its server, adapter, and
 * login remain current. Access-token renewal leaves that identity unchanged.
 */
function isCurrentDelete(context: DeleteContext, operation: DeleteOperation) {
  return (
    context.mounted.current &&
    context.active.current === operation &&
    context.scopeRef.current.version === operation.version &&
    !operation.controller.signal.aborted &&
    activeSessionKey() === operation.sessionKey
  );
}

function shouldReconcileDelete(code: RoleError['code']): boolean {
  return (
    code === 'default_role' ||
    code === 'version_conflict' ||
    code === 'unavailable' ||
    code === 'deletion_uncertain'
  );
}

/** Preserve prior uncertainty across explicit attempts; only a later
 * authoritative deletion response can clear the guard.
 */
function recordDeleteFailure(
  context: DeleteContext,
  operation: DeleteOperation,
  failure: unknown,
): RoleError {
  const error = safeDeleteError(failure);
  context.update(operation.version, (state) => ({
    ...state,
    deleted: undefined,
    error,
    uncertain:
      state.uncertain ||
      operation.uncertainBefore ||
      error.code === 'deletion_uncertain',
    acknowledged: false,
  }));
  return error;
}

/** Reconcile presentation after an acknowledged deletion or an outcome that
 * may have changed the catalog. A callback failure is separate feedback and
 * cannot reverse the mutation result or safely authorize an automatic retry.
 */
async function notifyRoleDelete(
  context: DeleteContext,
  operation: DeleteOperation,
): Promise<void> {
  if (!isCurrentDelete(context, operation) || !context.callback.current) return;
  try {
    await context.callback.current(operation.target);
  } catch (failure) {
    if (isCurrentDelete(context, operation)) {
      context.update(operation.version, (state) => ({
        ...state,
        refreshError: safeRoleError(failure, 'unexpected_response'),
      }));
    }
  }
}

/** Keep the synchronous lock through mutation and reconciliation. Only a
 * resolved adapter DELETE (the Gateway adapter resolves solely on empty 204)
 * records `deleted`; failures never infer absence from a catalog page.
 */
async function performRoleDelete(
  context: DeleteContext,
  operation: DeleteOperation,
): Promise<void> {
  let reconcile = false;
  try {
    try {
      await context.adapter.delete(
        context.serverId,
        { roleId: operation.target.id, version: operation.target.version },
        operation.controller.signal,
      );
      if (!isCurrentDelete(context, operation)) return;
      context.successfulVersion.current = operation.version;
      context.update(operation.version, (state) => ({
        ...state,
        busy: true,
        deleted: operation.target,
        error: undefined,
        refreshError: undefined,
        uncertain: false,
        acknowledged: false,
      }));
      reconcile = true;
    } catch (failure) {
      if (!isCurrentDelete(context, operation)) return;
      const error = recordDeleteFailure(context, operation, failure);
      reconcile = shouldReconcileDelete(error.code);
    }
    if (reconcile) await notifyRoleDelete(context, operation);
  } finally {
    if (context.active.current === operation) {
      const stillCurrent = isCurrentDelete(context, operation);
      context.active.current = undefined;
      if (stillCurrent) {
        context.update(operation.version, (state) =>
          state.busy ? { ...state, busy: false } : state,
        );
      }
    }
  }
}

/** Reset a settled presentation without erasing uncertainty or interrupting a
 * mutation/reconciliation that still owns the synchronous operation lock.
 */
function resetRoleDelete(context: DeleteContext): void {
  const { version, active, successfulVersion, update } = context;
  if (active.current?.version === version) return;
  if (successfulVersion.current === version)
    successfulVersion.current = undefined;
  update(version, (state) => ({
    ...emptyDeleteState(version),
    uncertain: state.uncertain,
    acknowledged: state.uncertain && state.acknowledged,
  }));
}

function useRoleDeleteActions(context: DeleteContext) {
  const { version, update } = context;
  const setAcknowledged = useCallback(
    (acknowledged: boolean) =>
      update(version, (state) =>
        state.uncertain && !state.busy && !state.deleted
          ? { ...state, acknowledged }
          : state,
      ),
    [update, version],
  );
  const reset = useCallback(() => resetRoleDelete(context), [context]);
  const submit = useCallback(
    async (role: ServerRole): Promise<void> => {
      const operation = prepareRoleDelete(context, role);
      if (operation) await performRoleDelete(context, operation);
    },
    [context],
  );
  return { submit, reset, setAcknowledged };
}

/** Own one deletion intent for the current server, adapter, and logical login.
 * The operation lock covers reconciliation, and only an authoritative adapter
 * success records the captured role as deleted. Uncertain results need explicit
 * acknowledgement; reset or catalog absence cannot identify who deleted it.
 * Same-session token renewal preserves state. Cancellation can stop local
 * waiting, but Servers may already have committed the command.
 * Replacing scope or unmounting retires hook updates, while an already invoked
 * consumer callback keeps ownership of its own asynchronous side effects.
 */
export function useDeleteRole(
  serverId: string,
  adapter: RolesAdapter,
  onReconcile?: (target: ServerRole) => void | Promise<void>,
) {
  const scope = useRoleScope(serverId, adapter);
  const { state, stateRef, update, mounted } = useDeleteState(scope.scopeRef);
  const active = useRef<DeleteOperation | undefined>(undefined);
  const successfulVersion = useRef<number | undefined>(undefined);
  const callback = useRef(onReconcile);
  callback.current = onReconcile;
  const version = scope.version;
  useEffect(() => {
    mounted.current = true;
    if (successfulVersion.current !== version)
      successfulVersion.current = undefined;
    return () => {
      mounted.current = false;
      const operation = active.current;
      if (operation?.version === version) {
        operation.controller.abort();
        if (active.current === operation) active.current = undefined;
      }
    };
  }, [version]);
  const context: DeleteContext = {
    version,
    serverId,
    adapter,
    scopeRef: scope.scopeRef,
    active,
    successfulVersion,
    callback,
    stateRef,
    update,
    mounted,
  };
  const actions = useRoleDeleteActions(context);
  return {
    busy: state.busy,
    deleted: state.deleted,
    error: state.error,
    refreshError: state.refreshError,
    uncertain: state.uncertain,
    acknowledged: state.acknowledged,
    ...actions,
  };
}
