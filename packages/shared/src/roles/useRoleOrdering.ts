import { useCallback, useEffect, useRef } from 'react';
import { isAccessVersion } from './memberRoles';
import {
  roleOrderAvailability,
  type RoleOrderAuthority,
  type RoleOrderDirection,
  type RoleOrderProposal,
} from './roleOrdering';
import { RoleError, type RolesAdapter, type ServerRole } from './roles';
import {
  activeSessionKey,
  safeRoleError,
  useRoleScope,
  useScopedState,
} from './roleHookSupport';

type RoleOrderingState = Readonly<{
  version: number;
  intent?: RoleOrderProposal;
  busy: boolean;
  reconciling: boolean;
  uncertain: boolean;
  error?: RoleError;
  status?: string;
  settledRoleId?: string;
  settledSequence: number;
}>;

type RoleOrderingOperation = Readonly<{
  version: number;
  sessionKey: string;
  roleId: string;
  controller: AbortController;
}>;

function emptyOrderingState(version: number): RoleOrderingState {
  return {
    version,
    busy: false,
    reconciling: false,
    uncertain: false,
    settledSequence: 0,
  };
}

function shouldReconcile(error: RoleError): boolean {
  return [
    'reorder_uncertain',
    'version_conflict',
    'conflict',
    'invalid_input',
    'unexpected_response',
  ].includes(error.code);
}

/** Own one confirmed role-order command at a time. The hook never mutates the
 * visible collection and never replays a write. Every acknowledged, conflicted
 * or uncertain command is followed by explicit catalog/authority reads. */
export function useRoleOrdering({
  serverId,
  adapter,
  roles,
  catalogComplete,
  accessVersion,
  authority,
  refreshCatalog,
  refreshAuthority,
}: Readonly<{
  serverId: string;
  adapter: RolesAdapter;
  roles: readonly ServerRole[];
  catalogComplete: boolean;
  accessVersion?: string;
  authority: RoleOrderAuthority;
  refreshCatalog: () => Promise<void>;
  refreshAuthority: () => Promise<void>;
}>) {
  const scope = useRoleScope(serverId, adapter, 'role-order');
  const { state, update } = useScopedState(scope.scopeRef, emptyOrderingState);
  const active = useRef<RoleOrderingOperation | undefined>(undefined);
  const current = useRef({
    roles,
    catalogComplete,
    accessVersion,
    authority,
    refreshCatalog,
    refreshAuthority,
  });
  current.current = {
    roles,
    catalogComplete,
    accessVersion,
    authority,
    refreshCatalog,
    refreshAuthority,
  };
  const version = scope.version;

  useEffect(
    () => () => {
      const operation = active.current;
      if (operation?.version === version) operation.controller.abort();
    },
    [version],
  );

  const availability = useCallback(
    (roleId: string, direction: RoleOrderDirection) =>
      roleOrderAvailability(
        current.current.roles,
        roleId,
        direction,
        current.current.authority,
        current.current.catalogComplete &&
          isAccessVersion(current.current.accessVersion) &&
          Boolean(adapter.reorder),
      ),
    [adapter],
  );

  const request = useCallback(
    (roleId: string, direction: RoleOrderDirection) => {
      if (active.current?.version === version || state.intent) return;
      const candidate = availability(roleId, direction);
      if (!candidate.proposal) return;
      update(version, (previous) => ({
        ...previous,
        intent: candidate.proposal,
        error: undefined,
        status: undefined,
        uncertain: false,
      }));
    },
    [availability, state.intent, update, version],
  );

  const cancel = useCallback(() => {
    if (active.current?.version === version || !state.intent) return;
    const roleId = state.intent.roleId;
    update(version, (previous) => ({
      ...previous,
      intent: undefined,
      settledRoleId: roleId,
      settledSequence: previous.settledSequence + 1,
    }));
  }, [state.intent, update, version]);

  const confirm = useCallback(async () => {
    const intent = state.intent;
    const sessionKey = activeSessionKey();
    const observedVersion = current.current.accessVersion;
    const reorder = adapter.reorder;
    if (
      !intent ||
      !sessionKey ||
      !reorder ||
      active.current?.version === version ||
      !isAccessVersion(observedVersion)
    ) {
      return;
    }
    const candidate = availability(intent.roleId, intent.direction).proposal;
    if (
      !candidate ||
      candidate.beforeRoleId !== intent.beforeRoleId ||
      candidate.roleName !== intent.roleName
    ) {
      update(version, (previous) => ({
        ...previous,
        intent: undefined,
        error: new RoleError('version_conflict'),
        settledRoleId: intent.roleId,
        settledSequence: previous.settledSequence + 1,
      }));
      return;
    }
    const operation: RoleOrderingOperation = {
      version,
      sessionKey,
      roleId: intent.roleId,
      controller: new AbortController(),
    };
    active.current = operation;
    update(version, (previous) => ({
      ...previous,
      busy: true,
      error: undefined,
      status: undefined,
    }));
    let error: RoleError | undefined;
    let acknowledged = false;
    try {
      await reorder(
        serverId,
        {
          roleId: intent.roleId,
          beforeRoleId: intent.beforeRoleId,
          accessVersion: observedVersion,
        },
        operation.controller.signal,
      );
      acknowledged = true;
    } catch (failure) {
      error = safeRoleError(failure, 'reorder_uncertain');
    }
    if (
      active.current !== operation ||
      scope.scopeRef.current.version !== operation.version ||
      activeSessionKey() !== operation.sessionKey
    ) {
      return;
    }
    const reconcile = acknowledged || (error && shouldReconcile(error));
    if (reconcile) {
      update(version, (previous) => ({ ...previous, reconciling: true }));
      await Promise.allSettled([
        current.current.refreshCatalog(),
        current.current.refreshAuthority(),
      ]);
    } else if (error?.code === 'forbidden') {
      await Promise.allSettled([current.current.refreshAuthority()]);
    }
    if (
      active.current !== operation ||
      scope.scopeRef.current.version !== operation.version ||
      activeSessionKey() !== operation.sessionKey
    ) {
      return;
    }
    active.current = undefined;
    update(version, (previous) => ({
      ...previous,
      intent: undefined,
      busy: false,
      reconciling: false,
      uncertain: error?.code === 'reorder_uncertain',
      error,
      status: acknowledged
        ? 'Servers confirmó el nuevo orden y volvimos a consultar el catálogo.'
        : undefined,
      settledRoleId: operation.roleId,
      settledSequence: previous.settledSequence + 1,
    }));
  }, [
    adapter,
    availability,
    scope.scopeRef,
    serverId,
    state.intent,
    update,
    version,
  ]);

  return {
    ...state,
    pending: state.busy || Boolean(state.intent),
    availability,
    request,
    cancel,
    confirm,
    clearFeedback: () =>
      update(version, (previous) => ({
        ...previous,
        error: undefined,
        status: undefined,
      })),
  };
}
