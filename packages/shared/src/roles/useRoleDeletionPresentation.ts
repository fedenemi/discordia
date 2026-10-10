import { useEffect } from 'react';
import { useCreateRole, useDeleteRole, useRoleCatalog } from './hooks';
import {
  mergeRoleCatalog,
  type RoleError,
  type RolesAdapter,
  type ServerRole,
} from './roles';
import { useRoleScope, useScopedState } from './roleHookSupport';
type Catalog = ReturnType<typeof useRoleCatalog>;
type Creation = ReturnType<typeof useCreateRole>;
type Deletion = ReturnType<typeof useDeleteRole>;
type Presentation = Readonly<{
  version: number;
  intent?: ServerRole;
  intentCatalog?: readonly ServerRole[];
  confirmation: string;
  deletedIds: ReadonlySet<string>;
  retiredIds: ReadonlySet<string>;
  recoveryCatalog?: readonly ServerRole[];
  terminalError?: RoleError;
  settledError?: RoleError;
}>;
type Owner = ReturnType<typeof useScopedState<Presentation>>;
type Context = Readonly<{
  owner: Owner;
  catalog: Catalog;
  creation: Creation;
  deletion: Deletion;
  terminal?: RoleError;
  freshCatalogRequired: boolean;
}>;
function emptyPresentation(version: number): Presentation {
  return {
    version,
    confirmation: '',
    deletedIds: new Set(),
    retiredIds: new Set(),
  };
}
function retireIntent(error?: RoleError): boolean {
  return (
    error?.code === 'version_conflict' ||
    error?.code === 'default_role' ||
    error?.code === 'unavailable'
  );
}
function accessError({ catalog, creation, terminal }: Context) {
  if (terminal) return terminal;
  if (
    ['session_expired', 'forbidden', 'unavailable'].includes(
      catalog.error?.code ?? '',
    )
  )
    return catalog.error;
  if (['session_expired', 'unavailable'].includes(creation.error?.code ?? ''))
    return creation.error;
  return undefined;
}
function unsettledFeedback({ owner: { state }, deletion }: Context) {
  return (
    deletion.error && !deletion.busy && state.settledError !== deletion.error
  );
}
function deriveContext(
  owner: Owner,
  catalog: Catalog,
  creation: Creation,
  deletion: Deletion,
): Context {
  const { state } = owner;
  const terminal =
    state.terminalError ??
    (deletion.error?.code === 'session_expired' ? deletion.error : undefined);
  const recovery =
    state.recoveryCatalog ??
    (retireIntent(deletion.error) ? state.intentCatalog : undefined);
  const freshCatalogRequired = Boolean(
    recovery &&
    (recovery === catalog.roles || catalog.loading || catalog.error),
  );
  return { owner, catalog, creation, deletion, terminal, freshCatalogRequired };
}
/** Retain authoritative UUIDs after feedback is reset. Reads cannot infer success. */
function useDeletionObservations(context: Context) {
  const {
    owner: { state, update },
    deletion,
    creation,
  } = context;
  useEffect(() => {
    const target = deletion.deleted;
    if (target)
      update(state.version, (current) => ({
        ...current,
        intent: undefined,
        confirmation: '',
        deletedIds: new Set([...current.deletedIds, target.id]),
      }));
  }, [deletion.deleted, state.version, update]);
  useRejectedObservation(context);
  useEffect(() => {
    const id = creation.created?.id;
    if (
      id &&
      (state.retiredIds.has(id) ||
        state.deletedIds.has(id) ||
        deletion.deleted?.id === id)
    )
      creation.reset();
  }, [
    creation.created?.id,
    creation.reset,
    state.retiredIds,
    state.deletedIds,
    deletion.deleted?.id,
  ]);
}
function useRejectedObservation({
  owner: { state, update },
  deletion,
}: Context) {
  useEffect(() => {
    const error = deletion.error;
    if (!error || state.settledError === error) return;
    update(state.version, (current) => ({
      ...current,
      terminalError:
        error.code === 'session_expired' ? error : current.terminalError,
      settledError: deletion.busy ? current.settledError : error,
      confirmation: deletion.busy ? current.confirmation : '',
      intent: retireIntent(error) ? undefined : current.intent,
      retiredIds:
        retireIntent(error) && current.intent
          ? new Set([...current.retiredIds, current.intent.id])
          : current.retiredIds,
      recoveryCatalog:
        retireIntent(error) && current.intent
          ? current.intentCatalog
          : current.recoveryCatalog,
    }));
  }, [
    deletion.busy,
    deletion.error,
    state.settledError,
    state.version,
    update,
  ]);
}
function createdSnapshot(context: Context) {
  const {
    owner: { state },
    creation,
    deletion,
  } = context;
  const created = creation.created;
  if (
    !created ||
    state.retiredIds.has(created.id) ||
    state.deletedIds.has(created.id) ||
    deletion.deleted?.id === created.id ||
    (retireIntent(deletion.error) && state.intent?.id === created.id)
  )
    return undefined;
  return created;
}
function presentationRoles(context: Context) {
  const {
    catalog,
    owner: { state },
    deletion,
  } = context;
  return accessError(context)
    ? []
    : mergeRoleCatalog(catalog.roles, createdSnapshot(context)).filter(
        (role) =>
          !state.deletedIds.has(role.id) && deletion.deleted?.id !== role.id,
      );
}
function selectionActions(context: Context, roles: readonly ServerRole[]) {
  const {
    owner: { state, update },
    deletion,
    creation,
    terminal,
    freshCatalogRequired,
    catalog,
  } = context;
  const select = (role: ServerRole) => {
    const observed = roles.find((candidate) => candidate.id === role.id);
    if (
      !observed ||
      observed.isDefault ||
      creation.busy ||
      deletion.busy ||
      terminal ||
      freshCatalogRequired
    )
      return;
    deletion.reset();
    update(state.version, (current) => ({
      ...current,
      intent: observed,
      intentCatalog: catalog.roles,
      confirmation: '',
    }));
  };
  const cancel = () => {
    if (deletion.busy || terminal) return;
    update(state.version, (current) => ({
      ...current,
      intent: undefined,
      confirmation: '',
    }));
  };
  const edit = (confirmation: string) => {
    if (deletion.busy || terminal || !state.intent) return;
    deletion.reset();
    update(state.version, (current) => ({ ...current, confirmation }));
  };
  return { select, cancel, edit };
}
function confirmationActions(context: Context) {
  const {
    owner: { state },
    deletion,
    creation,
    terminal,
    freshCatalogRequired,
  } = context;
  const acknowledge = (value: boolean) => {
    if (!terminal) deletion.setAcknowledged(value);
  };
  const confirm = () => {
    if (
      !state.intent ||
      terminal ||
      freshCatalogRequired ||
      unsettledFeedback(context) ||
      creation.busy ||
      deletion.busy ||
      state.confirmation !== state.intent.name ||
      (deletion.uncertain && !deletion.acknowledged)
    )
      return;
    void deletion.submit(state.intent);
  };
  return { acknowledge, confirm };
}
function presentationResult(context: Context) {
  const {
    owner: { state },
    deletion,
    creation,
    freshCatalogRequired,
  } = context;
  const hidden = accessError(context);
  const intent =
    hidden || deletion.deleted || retireIntent(deletion.error)
      ? undefined
      : state.intent;
  const roles = presentationRoles(context);
  return {
    deletion,
    roles,
    intent,
    confirmation:
      intent && !unsettledFeedback(context) ? state.confirmation : '',
    accessError: hidden,
    freshCatalogRequired,
    creation: { ...creation, created: createdSnapshot(context) },
    deletionStatus: deletion.deleted
      ? `Rol ${deletion.deleted.name} eliminado.`
      : undefined,
    ...selectionActions(context, roles),
    ...confirmationActions(context),
  };
}
/** Own presentation for a server/adapter/logical-login scope, including while
 * its panel is closed. Token renewal retains that scope. DELETE session expiry
 * is terminal until scope replacement; editing/canceling cannot revive controls.
 * Capture the catalog before submission: a failed read or first-page omission
 * cannot validate a retired create snapshot. Explicit later paging supplies the
 * current version/default flag; independently paged reads do not prove absence.
 * The transport hook locks through reconciliation. Exact-name consent is local
 * intent, never authorization or an automatic retry.
 */
export function useRoleDeletionPresentation(
  serverId: string,
  adapter: RolesAdapter,
  catalog: Catalog,
  creation: Creation,
) {
  const { scopeRef } = useRoleScope(serverId, adapter);
  const owner = useScopedState(scopeRef, emptyPresentation);
  const deletion = useDeleteRole(serverId, adapter, () => catalog.refresh());
  const context = deriveContext(owner, catalog, creation, deletion);
  useDeletionObservations(context);
  return presentationResult(context);
}
