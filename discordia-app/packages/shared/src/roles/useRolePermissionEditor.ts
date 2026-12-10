import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type RoleError, type RolesAdapter, type ServerRole } from './roles';
import { useEditRolePermissions } from './useEditRolePermissions';

export type RolePermissionEditorCatalog = Readonly<{
  roles: readonly ServerRole[];
  loaded: boolean;
  complete: boolean;
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  error?: RoleError;
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
}>;

export type RolePermissionRecovery = Readonly<{
  status: 'required' | 'reading' | 'awaiting-more' | 'ready' | 'unavailable';
  floor: number;
  request?: 'first' | 'more';
  sawLoading: boolean;
  freshRole?: ServerRole;
}>;

type RecoveryMap = Readonly<Record<string, RolePermissionRecovery>>;
type RecoveryStore = Readonly<{
  entries: RecoveryMap;
  ref: { current: RecoveryMap };
  set: (id: string, value?: RolePermissionRecovery) => void;
}>;
type CatalogTraversal = Readonly<{ roleId: string; sawLoading: boolean }>;
type Options = Readonly<{
  adapter: RolesAdapter;
  catalog: RolePermissionEditorCatalog;
  roles: readonly ServerRole[];
  creationBusy: boolean;
}>;

function useRecoveryStore(): RecoveryStore {
  const [entries, setEntries] = useState<RecoveryMap>({});
  const ref = useRef(entries);
  ref.current = entries;
  const set = useCallback((id: string, value?: RolePermissionRecovery) => {
    const next = { ...ref.current };
    if (value) next[id] = value;
    else delete next[id];
    ref.current = next;
    setEntries(next);
  }, []);
  return useMemo(() => ({ entries, ref, set }), [entries, set]);
}

function useObserveSelectedRole(
  roles: readonly ServerRole[],
  selected: ServerRole | undefined,
  setSelected: (role: ServerRole | undefined) => void,
): void {
  useEffect(() => {
    if (!selected) return;
    const observed = roles.find((role) => role.id === selected.id);
    if (
      observed &&
      observed.version >= selected.version &&
      observed !== selected
    )
      setSelected(observed);
  }, [roles, selected, setSelected]);
}

function useCatalogTraversal(
  catalog: RolePermissionEditorCatalog,
  selected: ServerRole | undefined,
  setSelected: (role: ServerRole | undefined) => void,
  recovery: RecoveryStore,
): (roleId: string) => void {
  const [traversal, setTraversal] = useState<CatalogTraversal>();
  const begin = useCallback(
    (roleId: string) => setTraversal({ roleId, sawLoading: true }),
    [],
  );
  useEffect(() => {
    if (!traversal) return;
    if (catalog.loading || catalog.loadingMore) {
      if (!traversal.sawLoading)
        setTraversal({ ...traversal, sawLoading: true });
      return;
    }
    if (!traversal.sawLoading || !catalog.loaded) return;
    finishCatalogTraversal(
      traversal,
      catalog,
      selected,
      setSelected,
      recovery,
      setTraversal,
    );
  }, [
    catalog.complete,
    catalog.error,
    catalog.loaded,
    catalog.loading,
    catalog.loadingMore,
    catalog.roles,
    recovery,
    selected,
    setSelected,
    traversal,
  ]);
  return begin;
}

function finishCatalogTraversal(
  traversal: CatalogTraversal,
  catalog: RolePermissionEditorCatalog,
  selected: ServerRole | undefined,
  setSelected: (role: ServerRole | undefined) => void,
  recovery: RecoveryStore,
  setTraversal: (value?: CatalogTraversal) => void,
): void {
  if (catalog.error) {
    setTraversal();
    return;
  }
  const fresh = catalog.roles.find((role) => role.id === traversal.roleId);
  if (fresh) {
    if (selected?.id === fresh.id && fresh.version >= selected.version)
      setSelected(fresh);
    setTraversal();
  } else if (catalog.complete) {
    recovery.set(traversal.roleId, {
      status: 'unavailable',
      floor: selected?.id === traversal.roleId ? selected.version : 0,
      sawLoading: false,
    });
    setTraversal();
  }
}

function useRequireFreshRole(
  selected: ServerRole | undefined,
  edit: ReturnType<typeof useEditRolePermissions>,
  recovery: RecoveryStore,
): void {
  useEffect(() => {
    if (!selected || !edit.requiresReload) return;
    const current = recovery.ref.current[selected.id];
    if (current?.status === 'reading') return;
    const floor = Math.max(
      current?.floor ?? 0,
      selected.version,
      edit.updated?.id === selected.id ? edit.updated.version : 0,
    );
    if (!current || floor > current.floor) {
      recovery.set(selected.id, {
        status: 'required',
        floor,
        sawLoading: false,
      });
    }
  }, [
    edit.requiresReload,
    edit.updated?.id,
    edit.updated?.version,
    recovery,
    selected,
  ]);
}

function useAdvanceRecoveryRead(
  catalog: RolePermissionEditorCatalog,
  selected: ServerRole | undefined,
  edit: ReturnType<typeof useEditRolePermissions>,
  recovery: RecoveryStore,
): void {
  useEffect(() => {
    const pending = Object.entries(recovery.entries).find(
      ([, state]) => state.status === 'reading',
    );
    if (!pending) return;
    const [roleId, state] = pending;
    const loading =
      state.request === 'first' ? catalog.loading : catalog.loadingMore;
    if (!state.sawLoading) {
      if (loading) recovery.set(roleId, { ...state, sawLoading: true });
      return;
    }
    if (catalog.loading || catalog.loadingMore || !catalog.loaded) return;
    if (catalog.error) {
      recovery.set(roleId, {
        status: 'required',
        floor: state.floor,
        sawLoading: false,
      });
      return;
    }
    const fresh = catalog.roles.find((role) => role.id === roleId);
    finishRecoveryRead(roleId, state, fresh, catalog, selected, edit, recovery);
  }, [
    catalog.complete,
    catalog.error,
    catalog.hasMore,
    catalog.loaded,
    catalog.loading,
    catalog.loadingMore,
    catalog.roles,
    edit.updated,
    recovery,
    selected,
  ]);
}

function finishRecoveryRead(
  roleId: string,
  state: RolePermissionRecovery,
  fresh: ServerRole | undefined,
  catalog: RolePermissionEditorCatalog,
  selected: ServerRole | undefined,
  edit: ReturnType<typeof useEditRolePermissions>,
  recovery: RecoveryStore,
): void {
  const floor = Math.max(
    state.floor,
    selected?.id === roleId ? selected.version : 0,
    edit.updated?.id === roleId ? edit.updated.version : 0,
  );
  if (fresh && fresh.version >= floor) {
    recovery.set(roleId, {
      status: 'ready',
      floor: fresh.version,
      sawLoading: false,
      freshRole: fresh,
    });
  } else if (!fresh && catalog.complete) {
    recovery.set(roleId, { status: 'unavailable', floor, sawLoading: false });
  } else if (!fresh && catalog.hasMore) {
    recovery.set(roleId, { status: 'awaiting-more', floor, sawLoading: false });
  } else {
    recovery.set(roleId, { status: 'required', floor, sawLoading: false });
  }
}

function usePermissionEditorEffects(
  catalog: RolePermissionEditorCatalog,
  roles: readonly ServerRole[],
  selected: ServerRole | undefined,
  setSelected: (role: ServerRole | undefined) => void,
  edit: ReturnType<typeof useEditRolePermissions>,
  recovery: RecoveryStore,
): (roleId: string) => void {
  useObserveSelectedRole(roles, selected, setSelected);
  const beginTraversal = useCatalogTraversal(
    catalog,
    selected,
    setSelected,
    recovery,
  );
  useRequireFreshRole(selected, edit, recovery);
  useAdvanceRecoveryRead(catalog, selected, edit, recovery);
  return beginTraversal;
}

type PermissionEditorActionState = {
  selected: ServerRole | undefined;
  setSelected: (role: ServerRole | undefined) => void;
  discardRequested: boolean;
  setDiscardRequested: (requested: boolean) => void;
  edit: ReturnType<typeof useEditRolePermissions>;
  recovery: RecoveryStore;
  catalog: RolePermissionEditorCatalog;
  creationBusy: boolean;
  beginTraversal: (roleId: string) => void;
};

type SelectionActionsInput = Pick<
  PermissionEditorActionState,
  'selected' | 'setSelected' | 'setDiscardRequested' | 'creationBusy'
> & { dirty: boolean; busy: boolean };

type RecoveryActionsInput = Pick<
  PermissionEditorActionState,
  | 'selected'
  | 'setSelected'
  | 'setDiscardRequested'
  | 'edit'
  | 'recovery'
  | 'catalog'
  | 'beginTraversal'
> & { currentRecovery?: RolePermissionRecovery };

function createSelectionActions(state: SelectionActionsInput) {
  return {
    select: (role: ServerRole) => selectRole(role, state),
    discard: () =>
      discardRole(state.busy, state.setSelected, state.setDiscardRequested),
  };
}

function createRecoveryActions(state: RecoveryActionsInput) {
  return {
    useSaved: () =>
      resetFromFreshRole(
        state.selected,
        state.currentRecovery,
        state.edit,
        state.recovery,
        state.setSelected,
        state.setDiscardRequested,
      ),
    refresh: () =>
      refreshCatalog(
        state.selected,
        state.edit,
        state.recovery,
        state.catalog,
        state.beginTraversal,
      ),
    loadMore: () =>
      loadCatalogPage(state.selected, state.recovery, state.catalog),
  };
}

function usePermissionEditorActions(state: PermissionEditorActionState) {
  const { selected, edit, recovery, catalog, creationBusy } = state;
  const saved = edit.updated?.id === selected?.id ? edit.updated : undefined;
  const currentRecovery = selected ? recovery.entries[selected.id] : undefined;
  return {
    selected,
    saved,
    edit,
    busy: edit.busy,
    dirty: edit.dirty,
    currentRecovery,
    discardRequested: state.discardRequested,
    discardChanges: () => {
      if (creationBusy || edit.busy) return;
      edit.discardChanges();
      state.setDiscardRequested(false);
    },
    ...createSelectionActions({
      selected,
      dirty: edit.dirty,
      creationBusy,
      busy: edit.busy,
      setSelected: state.setSelected,
      setDiscardRequested: state.setDiscardRequested,
    }),
    ...createRecoveryActions({
      selected,
      currentRecovery,
      edit,
      recovery,
      catalog,
      beginTraversal: state.beginTraversal,
      setSelected: state.setSelected,
      setDiscardRequested: state.setDiscardRequested,
    }),
    ...getEditorControlState(edit, catalog, creationBusy, currentRecovery),
    accessError:
      edit.error?.code === 'session_expired' ||
      edit.error?.code === 'unavailable'
        ? edit.error
        : undefined,
  };
}

function getEditorControlState(
  edit: ReturnType<typeof useEditRolePermissions>,
  catalog: RolePermissionEditorCatalog,
  creationBusy: boolean,
  recovery?: RolePermissionRecovery,
) {
  const blocked = edit.requiresReload || Boolean(recovery);
  const unavailable = recovery?.status === 'unavailable';
  return {
    rebaseDisabled: recovery?.status !== 'ready' || edit.busy,
    unavailable,
    submitDisabled:
      creationBusy ||
      edit.busy ||
      catalog.loading ||
      catalog.loadingMore ||
      blocked,
    controlsDisabled: creationBusy || edit.busy || unavailable,
    rowActionsDisabled: creationBusy || edit.busy,
  };
}

function selectRole(
  role: ServerRole,
  state: {
    selected: ServerRole | undefined;
    dirty: boolean;
    creationBusy: boolean;
    busy: boolean;
    setSelected: (role: ServerRole | undefined) => void;
    setDiscardRequested: (requested: boolean) => void;
  },
): void {
  if (state.creationBusy || state.busy || role.id === state.selected?.id)
    return;
  if (state.dirty) {
    state.setDiscardRequested(true);
    return;
  }
  state.setSelected(role);
  state.setDiscardRequested(false);
}

function discardRole(
  busy: boolean,
  setSelected: (role: ServerRole | undefined) => void,
  setDiscardRequested: (requested: boolean) => void,
): void {
  if (busy) return;
  setSelected(undefined);
  setDiscardRequested(false);
}

function resetFromFreshRole(
  selected: ServerRole | undefined,
  current: RolePermissionRecovery | undefined,
  edit: ReturnType<typeof useEditRolePermissions>,
  recovery: RecoveryStore,
  setSelected: (role: ServerRole | undefined) => void,
  setDiscardRequested: (requested: boolean) => void,
): void {
  const fresh = current?.freshRole;
  if (!selected || current?.status !== 'ready' || !fresh) return;
  edit.resetFromRole(fresh);
  setSelected(fresh);
  recovery.set(selected.id);
  setDiscardRequested(false);
}

function refreshCatalog(
  selected: ServerRole | undefined,
  edit: ReturnType<typeof useEditRolePermissions>,
  recovery: RecoveryStore,
  catalog: RolePermissionEditorCatalog,
  beginTraversal: (roleId: string) => void,
): void {
  if (selected && (recovery.ref.current[selected.id] || edit.requiresReload))
    startRecoveryRead(selected, edit, recovery, 'first');
  if (selected) beginTraversal(selected.id);
  void catalog.refresh();
}

function loadCatalogPage(
  selected: ServerRole | undefined,
  recovery: RecoveryStore,
  catalog: RolePermissionEditorCatalog,
): void {
  const current = selected ? recovery.ref.current[selected.id] : undefined;
  if (selected && current?.status === 'awaiting-more')
    startRecoveryRead(selected, undefined, recovery, 'more', current);
  void catalog.loadMore();
}

function startRecoveryRead(
  selected: ServerRole,
  edit: ReturnType<typeof useEditRolePermissions> | undefined,
  recovery: RecoveryStore,
  request: 'first' | 'more',
  current?: RolePermissionRecovery,
): void {
  const floor = Math.max(
    current?.floor ?? 0,
    selected.version,
    edit?.updated?.id === selected.id ? edit.updated.version : 0,
  );
  recovery.set(selected.id, {
    status: 'reading',
    floor,
    request,
    sawLoading: true,
  });
}

/** Owns selection, dirty-draft confirmation, and recovery across dialog closure.
 * Catalog pages are snapshots; only a traversal requested after a conflict or
 * uncertain write can authorize explicit rebase. The revision floor includes
 * every selected, acknowledged, and previously observed catalog version.
 */
export function useRolePermissionEditor({
  adapter,
  catalog,
  roles,
  creationBusy,
}: Options) {
  const [selected, setSelected] = useState<ServerRole>();
  const [discardRequested, setDiscardRequested] = useState(false);
  const recovery = useRecoveryStore();
  const onUpdated = useCallback(
    (role: ServerRole) => {
      setSelected(role);
      return catalog.refresh();
    },
    [catalog.refresh],
  );
  const edit = useEditRolePermissions(selected, adapter, onUpdated);
  const beginTraversal = usePermissionEditorEffects(
    catalog,
    roles,
    selected,
    setSelected,
    edit,
    recovery,
  );
  return usePermissionEditorActions({
    selected,
    setSelected,
    discardRequested,
    setDiscardRequested,
    edit,
    recovery,
    catalog,
    creationBusy,
    beginTraversal,
  });
}
