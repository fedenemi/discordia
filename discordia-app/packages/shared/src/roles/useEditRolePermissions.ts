import { useCallback, useEffect, useRef } from 'react';
import {
  RoleError,
  validateRolePermissions,
  type ReplaceRolePermissionsInput,
  type RolePermission,
  type RolesAdapter,
  type ServerRole,
} from './roles';
import {
  activeSessionKey,
  useRoleScope,
  useScopedState,
  type MutableRef,
  type ScopeRef,
  type ScopedUpdate,
} from './roleHookSupport';

type EditState = Readonly<{
  version: number;
  baseline?: ServerRole;
  permissions: readonly RolePermission[];
  permissionsError?: string;
  versionError?: string;
  invalidPermissions: boolean;
  busy: boolean;
  updated?: ServerRole;
  error?: RoleError;
  refreshError?: RoleError;
  requiresReload: boolean;
  /** Highest catalog revision observed while this draft needs explicit review. */
  requiredReviewVersion?: number;
  retired: boolean;
}>;

type EditOperation = Readonly<{
  version: number;
  serverId: string;
  roleId: string;
  sessionKey: string;
  controller: AbortController;
  input: ReplaceRolePermissionsInput;
}>;

type PermissionDraft = Readonly<{
  version: number;
  permissions: readonly RolePermission[];
  invalid: boolean;
  pending: boolean;
}>;

type EditContext = Readonly<{
  version: number;
  serverId: string;
  roleId: string | undefined;
  scopeRef: ScopeRef;
  active: MutableRef<EditOperation | undefined>;
  mounted: MutableRef<boolean>;
  draft: MutableRef<PermissionDraft>;
  callback: MutableRef<
    ((role: ServerRole) => void | Promise<void>) | undefined
  >;
  acknowledged: MutableRef<
    Readonly<{
      version: number;
      acknowledgedVersion?: number;
      operation?: EditOperation;
    }>
  >;
  state: EditState;
  update: ScopedUpdate<EditState>;
}>;

type PreparedEdit = Readonly<{ operation: EditOperation }>;

function samePermissions(
  left: readonly RolePermission[],
  right: readonly RolePermission[],
): boolean {
  return (
    left.length === right.length &&
    left.every((permission, index) => permission === right[index])
  );
}

function initialEditState(version: number, role?: ServerRole): EditState {
  if (!role) {
    return {
      version,
      permissions: [],
      invalidPermissions: false,
      busy: false,
      requiresReload: false,
      retired: false,
    };
  }
  const grants = validateRolePermissions({
    permissions: role.permissions,
    version: 1,
  });
  const revision = validateRolePermissions({
    permissions: [],
    version: role.version,
  });
  const permissions = grants.input?.permissions ?? [];
  return {
    version,
    baseline: { ...role, permissions: [...permissions] },
    permissions: [...permissions],
    permissionsError: grants.permissionsError,
    versionError: revision.versionError,
    invalidPermissions: grants.input === undefined,
    busy: false,
    requiresReload: false,
    retired: false,
  };
}

function safeEditError(failure: unknown): RoleError {
  if (!(failure instanceof RoleError)) return new RoleError('update_uncertain');
  if (
    failure.code === 'network_error' ||
    failure.code === 'unexpected_response' ||
    failure.code === 'creation_uncertain'
  ) {
    return new RoleError('update_uncertain');
  }
  return new RoleError(failure.code);
}

function safeRefreshError(failure: unknown): RoleError {
  return failure instanceof RoleError
    ? new RoleError(failure.code)
    : new RoleError('unexpected_response');
}

function isDirty(state: EditState): boolean {
  return Boolean(
    state.baseline &&
    !samePermissions(state.permissions, state.baseline.permissions),
  );
}

function requireReviewAtRevision(state: EditState, version: number): EditState {
  return {
    ...state,
    requiresReload: true,
    requiredReviewVersion: Math.max(state.requiredReviewVersion ?? 0, version),
  };
}

function observedRole(state: EditState, role: ServerRole): EditState {
  const grants = validateRolePermissions({
    permissions: role.permissions,
    version: 1,
  });
  const revision = validateRolePermissions({
    permissions: [],
    version: role.version,
  });
  if (!grants.input || revision.versionError) return state;
  const incoming: ServerRole = {
    ...role,
    permissions: [...grants.input.permissions],
  };
  const floor = Math.max(
    state.baseline?.version ?? 0,
    state.updated?.version ?? 0,
    state.requiredReviewVersion ?? 0,
  );
  if (
    incoming.version < floor ||
    incoming.version === state.baseline?.version
  ) {
    return state;
  }
  if (state.retired) return state;
  if (
    state.requiresReload ||
    state.busy ||
    state.invalidPermissions ||
    isDirty(state)
  ) {
    return requireReviewAtRevision(state, incoming.version);
  }
  return {
    ...state,
    baseline: incoming,
    permissions: [...incoming.permissions],
    permissionsError: undefined,
    versionError: undefined,
    invalidPermissions: false,
    requiredReviewVersion: undefined,
    error: undefined,
    refreshError: undefined,
  };
}

function isCurrentScope(
  context: EditContext,
  operation: EditOperation,
): boolean {
  return (
    context.mounted.current &&
    context.scopeRef.current.version === operation.version &&
    context.scopeRef.current.serverId === operation.serverId &&
    context.scopeRef.current.resourceId === operation.roleId &&
    !operation.controller.signal.aborted &&
    activeSessionKey() === operation.sessionKey
  );
}

function isCurrentEdit(
  context: EditContext,
  operation: EditOperation,
): boolean {
  return (
    context.active.current === operation && isCurrentScope(context, operation)
  );
}

function recordLocalValidation(
  context: EditContext,
  validation: ReturnType<typeof validateRolePermissions>,
): void {
  context.update(context.version, (current) => ({
    ...current,
    permissionsError: validation.permissionsError,
    versionError: validation.versionError,
    invalidPermissions: validation.permissionsError !== undefined,
    error: validation.input ? undefined : new RoleError('invalid_input'),
  }));
}

function recordMissingSession(context: EditContext): void {
  context.update(context.version, (current) => ({
    ...current,
    busy: false,
    error: new RoleError('session_expired'),
    retired: true,
  }));
}

function prepareRoleEdit(context: EditContext): PreparedEdit | undefined {
  const { active, draft, scopeRef, state, update, version, roleId } = context;
  if (!context.mounted.current || scopeRef.current.version !== version) return;
  if (active.current?.version === version || state.busy) return;
  if (!roleId || !state.baseline || state.requiresReload || state.retired)
    return;
  const inputDraft =
    draft.current.version === version ? draft.current : undefined;
  if (inputDraft?.invalid ?? state.invalidPermissions) return;

  const validation = validateRolePermissions({
    permissions: inputDraft?.permissions ?? state.permissions,
    version: state.baseline.version,
  });
  recordLocalValidation(context, validation);
  if (!validation.input) return;

  const currentSessionKey = scopeRef.current.sessionKey;
  if (!currentSessionKey || activeSessionKey() !== currentSessionKey) {
    recordMissingSession(context);
    return;
  }
  const operation: EditOperation = {
    version,
    serverId: context.serverId,
    roleId,
    sessionKey: currentSessionKey,
    controller: new AbortController(),
    input: validation.input,
  };
  active.current = operation;
  update(version, (current) => ({
    ...current,
    busy: true,
    permissionsError: undefined,
    versionError: undefined,
    invalidPermissions: false,
    error: undefined,
  }));
  return { operation };
}

function confirmedRole(
  role: ServerRole,
  operation: EditOperation,
): ServerRole | undefined {
  if (role.id !== operation.roleId || role.serverId !== operation.serverId) {
    return undefined;
  }
  const validation = validateRolePermissions({
    permissions: role.permissions,
    version: role.version,
  });
  if (!validation.input || validation.input.version < operation.input.version) {
    return undefined;
  }
  if (
    role.permissions.length !== validation.input.permissions.length ||
    !role.permissions.every(
      (permission, index) =>
        permission === validation.input?.permissions[index],
    ) ||
    !samePermissions(validation.input.permissions, operation.input.permissions)
  ) {
    return undefined;
  }
  return { ...role, permissions: [...validation.input.permissions] };
}

function recordRoleEditFailure(
  context: EditContext,
  operation: EditOperation,
  failure: unknown,
): void {
  if (!isCurrentEdit(context, operation)) return;
  const error = safeEditError(failure);
  const reload =
    error.code === 'version_conflict' ||
    error.code === 'conflict' ||
    error.code === 'update_uncertain';
  const retired =
    error.code === 'session_expired' || error.code === 'unavailable';
  context.update(operation.version, (state) => ({
    ...state,
    busy: false,
    error,
    requiresReload: state.requiresReload || reload,
    retired: state.retired || retired,
  }));
}

async function notifyRoleUpdated(
  context: EditContext,
  operation: EditOperation,
  role: ServerRole,
): Promise<void> {
  try {
    await context.callback.current?.(role);
  } catch (failure) {
    if (
      !isCurrentScope(context, operation) ||
      context.acknowledged.current.operation !== operation
    ) {
      return;
    }
    context.update(operation.version, (state) =>
      state.updated?.version === role.version
        ? { ...state, refreshError: safeRefreshError(failure) }
        : state,
    );
  }
}

function acknowledgeRoleEdit(
  context: EditContext,
  operation: EditOperation,
  role: ServerRole,
): void {
  context.active.current = undefined;
  context.acknowledged.current = {
    version: operation.version,
    acknowledgedVersion: role.version,
    operation,
  };
  context.draft.current = {
    version: operation.version,
    permissions: role.permissions,
    invalid: false,
    pending: true,
  };
  context.update(operation.version, (state) =>
    acknowledgedEditState(state, role),
  );
}

function acknowledgedEditState(state: EditState, role: ServerRole): EditState {
  // Use the latest queued state: catalog props may advance while this PUT is
  // pending, and an older acknowledgement cannot cover a newer review revision.
  const requiredReviewVersion = state.requiredReviewVersion;
  const requiresReload =
    state.requiresReload &&
    (requiredReviewVersion === undefined ||
      role.version < requiredReviewVersion);
  return {
    ...state,
    baseline: role,
    permissions: role.permissions,
    permissionsError: undefined,
    versionError: undefined,
    invalidPermissions: false,
    busy: false,
    updated: role,
    error: undefined,
    refreshError: undefined,
    requiresReload,
    requiredReviewVersion: requiresReload ? requiredReviewVersion : undefined,
    retired: false,
  };
}

async function performRoleEdit(
  context: EditContext,
  prepared: PreparedEdit,
): Promise<void> {
  const { operation } = prepared;
  try {
    const result = await context.scopeRef.current.adapter.replacePermissions(
      operation.serverId,
      operation.roleId,
      operation.input,
      operation.controller.signal,
    );
    if (!isCurrentEdit(context, operation)) return;
    const role = confirmedRole(result, operation);
    if (!role) throw new RoleError('update_uncertain');
    acknowledgeRoleEdit(context, operation, role);
    await notifyRoleUpdated(context, operation, role);
  } catch (failure) {
    recordRoleEditFailure(context, operation, failure);
  } finally {
    if (context.active.current === operation) {
      const current = isCurrentEdit(context, operation);
      context.active.current = undefined;
      if (current) {
        context.update(operation.version, (state) =>
          state.busy ? { ...state, busy: false } : state,
        );
      }
    }
  }
}

function applyValidPermissionDraft(
  current: EditState,
  permissions: readonly RolePermission[],
): EditState {
  if (current.busy || current.retired) return current;
  return {
    ...current,
    permissions,
    permissionsError: undefined,
    invalidPermissions: false,
    error:
      current.requiresReload || current.retired ? current.error : undefined,
  };
}

function setEditPermissions(
  context: EditContext,
  permissions: readonly RolePermission[],
): void {
  const { active, draft, update, version } = context;
  if (
    !context.roleId ||
    context.scopeRef.current.version !== version ||
    active.current?.version === version ||
    context.state.retired
  ) {
    return;
  }
  const validation = validateRolePermissions({ permissions, version: 1 });
  if (!validation.input) {
    draft.current = {
      ...draft.current,
      version,
      invalid: true,
      pending: true,
    };
    update(version, (current) =>
      current.busy || current.retired
        ? current
        : {
            ...current,
            permissionsError: validation.permissionsError,
            invalidPermissions: true,
          },
    );
    return;
  }
  const normalized = validation.input.permissions;
  draft.current = {
    version,
    permissions: normalized,
    invalid: false,
    pending: true,
  };
  update(version, (current) => applyValidPermissionDraft(current, normalized));
}

function rebaseRoleState(
  current: EditState,
  baseline: ServerRole,
  revision: number,
): EditState {
  const floor = Math.max(
    current.baseline?.version ?? 0,
    current.updated?.version ?? 0,
    current.requiredReviewVersion ?? 0,
  );
  if (revision < floor) return current;
  return {
    ...current,
    baseline,
    permissions: baseline.permissions,
    permissionsError: undefined,
    versionError: undefined,
    invalidPermissions: false,
    busy: false,
    error: undefined,
    refreshError: undefined,
    requiresReload: false,
    requiredReviewVersion: undefined,
    retired: false,
  };
}

function resetRoleEdit(context: EditContext, freshRole: ServerRole): void {
  const { active, draft, update, version } = context;
  if (
    !context.mounted.current ||
    !context.roleId ||
    context.scopeRef.current.version !== version ||
    active.current?.version === version ||
    freshRole.id !== context.roleId ||
    freshRole.serverId !== context.serverId
  ) {
    return;
  }
  const validation = validateRolePermissions({
    permissions: freshRole.permissions,
    version: freshRole.version,
  });
  if (!validation.input) return;
  const input = validation.input;
  const floor = Math.max(
    context.state.baseline?.version ?? 0,
    context.state.updated?.version ?? 0,
    context.state.requiredReviewVersion ?? 0,
    context.acknowledged.current.acknowledgedVersion ?? 0,
  );
  if (input.version < floor) return;
  const baseline = { ...freshRole, permissions: [...input.permissions] };
  draft.current = {
    version,
    permissions: baseline.permissions,
    invalid: false,
    pending: true,
  };
  update(version, (current) =>
    rebaseRoleState(current, baseline, input.version),
  );
  const acknowledgedVersion = context.acknowledged.current.acknowledgedVersion;
  if (
    acknowledgedVersion !== undefined &&
    input.version >= acknowledgedVersion
  ) {
    context.acknowledged.current = { version };
  }
}

function useRoleEditLifecycle(
  role: ServerRole | undefined,
  version: number,
  scopeRef: ScopeRef,
  active: MutableRef<EditOperation | undefined>,
  mounted: MutableRef<boolean>,
  update: ScopedUpdate<EditState>,
): void {
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const operation = active.current;
      if (operation) {
        operation.controller.abort();
        if (active.current === operation) active.current = undefined;
      }
    };
  }, [active, mounted, version]);
  useEffect(() => {
    if (!role || scopeRef.current.version !== version) return;
    update(version, (current) => observedRole(current, role));
  }, [role, scopeRef, update, version]);
}

type RoleEditData = Readonly<{
  version: number;
  serverId: string;
  roleId: string | undefined;
  scopeRef: ScopeRef;
  state: EditState;
  update: ScopedUpdate<EditState>;
  active: MutableRef<EditOperation | undefined>;
  mounted: MutableRef<boolean>;
  draft: MutableRef<PermissionDraft>;
}>;

function useRoleEditDraft(
  version: number,
  state: EditState,
): MutableRef<PermissionDraft> {
  const draft = useRef<PermissionDraft>({
    version,
    permissions: state.permissions,
    invalid: state.invalidPermissions,
    pending: false,
  });
  if (draft.current.version !== version) {
    draft.current = {
      version,
      permissions: state.permissions,
      invalid: state.invalidPermissions,
      pending: false,
    };
  } else if (draft.current.pending) {
    if (
      draft.current.permissions === state.permissions &&
      draft.current.invalid === state.invalidPermissions
    ) {
      draft.current = { ...draft.current, pending: false };
    }
  } else if (
    draft.current.permissions !== state.permissions ||
    draft.current.invalid !== state.invalidPermissions
  ) {
    draft.current = {
      version,
      permissions: state.permissions,
      invalid: state.invalidPermissions,
      pending: false,
    };
  }
  return draft;
}

function useRoleEditData(
  role: ServerRole | undefined,
  adapter: RolesAdapter,
): RoleEditData {
  const serverId = role?.serverId ?? '';
  const roleId = role?.id;
  const scope = useRoleScope(serverId, adapter, roleId ?? null);
  const roleRef = useRef(role);
  roleRef.current = role;
  const initialState = useCallback(
    (version: number) => initialEditState(version, roleRef.current),
    [],
  );
  const { state, update } = useScopedState(scope.scopeRef, initialState);
  const active = useRef<EditOperation | undefined>(undefined);
  const mounted = useRef(true);
  const draft = useRoleEditDraft(scope.version, state);
  return {
    version: scope.version,
    serverId,
    roleId,
    scopeRef: scope.scopeRef,
    state,
    update,
    active,
    mounted,
    draft,
  };
}

function useRoleEditAcknowledgement(
  version: number,
  state: EditState,
): EditContext['acknowledged'] {
  const acknowledged = useRef<{
    version: number;
    acknowledgedVersion?: number;
    operation?: EditOperation;
  }>({ version, acknowledgedVersion: state.updated?.version });
  if (acknowledged.current.version !== version) {
    acknowledged.current = {
      version,
      acknowledgedVersion: state.updated?.version,
    };
  }
  return acknowledged;
}

function useRoleEditContext(
  role: ServerRole | undefined,
  adapter: RolesAdapter,
  onUpdated?: (role: ServerRole) => void | Promise<void>,
): EditContext {
  const data = useRoleEditData(role, adapter);
  const callback = useRef(onUpdated);
  callback.current = onUpdated;
  const acknowledged = useRoleEditAcknowledgement(data.version, data.state);
  const context: EditContext = {
    ...data,
    callback,
    acknowledged,
  };
  useRoleEditLifecycle(
    role,
    data.version,
    data.scopeRef,
    data.active,
    data.mounted,
    data.update,
  );
  return context;
}

function useRoleEditActions(context: EditContext) {
  const { state } = context;
  const setPermissions = useCallback(
    (permissions: readonly RolePermission[]) =>
      setEditPermissions(context, permissions),
    [context],
  );
  // Revert only the draft. Keep the acknowledged baseline and any outstanding
  // version/recovery fence; discarding local edits is not a fresh server read.
  const discardChanges = useCallback(() => {
    if (context.state.baseline)
      setEditPermissions(context, context.state.baseline.permissions);
  }, [context]);
  const submit = useCallback(async (): Promise<void> => {
    const prepared = prepareRoleEdit(context);
    if (prepared) await performRoleEdit(context, prepared);
  }, [context]);
  const resetFromRole = useCallback(
    (freshRole: ServerRole) => resetRoleEdit(context, freshRole),
    [context],
  );
  return {
    permissions: state.permissions,
    dirty: isDirty(state),
    permissionsError: state.permissionsError,
    versionError: state.versionError,
    busy: state.busy,
    updated: state.updated,
    error: state.error,
    refreshError: state.refreshError,
    requiresReload: state.requiresReload,
    setPermissions,
    discardChanges,
    submit,
    resetFromRole,
  };
}

/** Keep permission editing in shared state so Web and Mobile send the same full
 * explicit grant set against the last reviewed role version. These grants do
 * not describe the current actor's effective access; Servers remains the
 * authority for membership, edit ceilings, and the own-administrator guard.
 * Conflicts and lost acknowledgements preserve the draft but require a fresh
 * catalog result and explicit consumer review before rebase. A commit is exposed
 * before the optional refresh callback runs; callback/read failure is separate
 * and never repeats the PUT. Cancellation retires local work only and cannot
 * roll back a replacement already committed by Servers.
 */
export function useEditRolePermissions(
  role: ServerRole | undefined,
  adapter: RolesAdapter,
  onUpdated?: (role: ServerRole) => void | Promise<void>,
) {
  return useRoleEditActions(useRoleEditContext(role, adapter, onUpdated));
}
