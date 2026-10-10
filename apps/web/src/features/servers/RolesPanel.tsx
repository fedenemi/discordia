import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  mergeRoleCatalog,
  useAuthSession,
  useCreateRole,
  useNamedRoleMembers,
  useRoleCatalog,
  type RoleError,
  type ProfileNamesReader,
  type RoleMembersAdapter,
  type RolesAdapter,
  type ServerRole,
} from '@discordia/shared';
import './roles.css';

type Props = Readonly<{
  serverId: string;
  adapter: RolesAdapter & RoleMembersAdapter;
  /** Tests may inject a deterministic reader; the app supplies its stable Gateway reader. */
  namesReader?: ProfileNamesReader;
}>;
type CatalogState = ReturnType<typeof useRoleCatalog>;
type CreationState = ReturnType<typeof useCreateRole>;
type RoleSelection = Readonly<{ roleId: string; name: string }>;
type ScopedSelection = Readonly<{
  scope: string;
  selection: RoleSelection | null;
}>;

const unavailableNamesReader: ProfileNamesReader = async () => new Map();

export function RolesPanel({ serverId, adapter, namesReader }: Props) {
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const openPanel = () => {
    setOpened(true);
    setOpen(true);
  };
  const closePanel = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  return (
    <div className="roles-panel-entry">
      <button
        ref={trigger}
        className="servers-primary"
        type="button"
        aria-expanded={open}
        onClick={openPanel}
      >
        Roles
      </button>
      {opened && (
        <RolesWorkspace
          serverId={serverId}
          adapter={adapter}
          namesReader={namesReader}
          open={open}
          onClose={closePanel}
        />
      )}
    </div>
  );
}

/**
 * Keep this owner mounted after the first open so collapsing the panel cannot
 * bypass Shared's uncertain-create acknowledgement. Catalog pages are separate
 * snapshots; the confirmed response is merged for visibility without advancing
 * the cursor, and terminal access loss hides both cached rows and that snapshot.
 */
function RolesWorkspace({
  serverId,
  adapter,
  namesReader = unavailableNamesReader,
  open,
  onClose,
}: Props & { open: boolean; onClose: () => void }) {
  const selection = useRoleSelection(serverId, open);
  const field = useRef<HTMLInputElement>(null);
  const workspace = useRoleWorkspaceData(
    serverId,
    selection.roleId,
    adapter,
    namesReader,
  );
  const selected = selection.selected;
  const selectedRoleName = getSelectedRoleName(selected, workspace.roles);
  useEffect(() => {
    if (open) field.current?.focus();
  }, [open]);
  if (!open) return null;
  return (
    <RoleDialog
      onClose={() => selection.close(onClose)}
      closeDisabled={workspace.creation.busy}
    >
      {workspace.accessError ? (
        <RoleMessage message={workspace.accessError.message} />
      ) : (
        <>
          <RoleCatalog
            state={workspace.catalog}
            roles={workspace.roles}
            selectedRoleId={workspace.selectedRoleId}
            onSelectRole={selection.select}
          />
          {workspace.selectedRoleId && selectedRoleName && (
            <RoleMembers
              state={workspace.members}
              roleName={selectedRoleName}
            />
          )}
          <RoleCreation state={workspace.creation} field={field} />
        </>
      )}
    </RoleDialog>
  );
}

function getSelectedRoleName(
  selected: RoleSelection | null,
  roles: readonly ServerRole[],
): string | undefined {
  if (!selected) return undefined;
  return (
    roles.find((role) => role.id === selected.roleId)?.name ?? selected.name
  );
}

function useRoleSelection(serverId: string, open: boolean) {
  const { session } = useAuthSession();
  const scope = `${serverId}\u0000${session?.identity.userId ?? ''}\u0000${session?.identity.sessionId ?? ''}`;
  const [selectionState, setSelectionState] = useState<ScopedSelection>(() => ({
    scope,
    selection: null,
  }));
  if (selectionState.scope !== scope) {
    setSelectionState({ scope, selection: null });
  }
  const selected = selectionState.selection;
  return {
    selected,
    roleId: open ? (selected?.roleId ?? null) : null,
    select: (role: ServerRole) =>
      setSelectionState({
        scope,
        selection: { roleId: role.id, name: role.name },
      }),
    close: (onClose: () => void) => {
      setSelectionState({ scope, selection: null });
      onClose();
    },
  };
}

function useRoleWorkspaceData(
  serverId: string,
  selectedRoleId: string | null,
  adapter: RolesAdapter & RoleMembersAdapter,
  namesReader?: ProfileNamesReader,
) {
  const catalog = useRoleCatalog(serverId, adapter);
  const creation = useCreateRole(serverId, adapter, () => catalog.refresh());
  const accessError = getWorkspaceAccessError(catalog.error, creation.error);
  const roles = accessError
    ? []
    : mergeRoleCatalog(catalog.roles, creation.created);
  const currentRoleId = accessError ? null : selectedRoleId;
  const members = useNamedRoleMembers(
    serverId,
    currentRoleId,
    adapter,
    namesReader ?? unavailableNamesReader,
  );
  return {
    catalog,
    creation,
    accessError,
    roles,
    members,
    selectedRoleId: currentRoleId,
  };
}

function getWorkspaceAccessError(
  catalogError: RoleError | undefined,
  creationError: RoleError | undefined,
): RoleError | undefined {
  if (isCatalogAccessLoss(catalogError)) return catalogError;
  if (
    creationError?.code === 'session_expired' ||
    creationError?.code === 'unavailable'
  ) {
    return creationError;
  }
  return undefined;
}

function isCatalogAccessLoss(error?: RoleError): boolean {
  return (
    error?.code === 'session_expired' ||
    error?.code === 'forbidden' ||
    error?.code === 'unavailable'
  );
}

function RoleDialog({
  onClose,
  closeDisabled,
  children,
}: {
  onClose: () => void;
  closeDisabled: boolean;
  children: ReactNode;
}) {
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeButton.current?.focus();
  }, []);
  return (
    <div className="roles-panel__backdrop">
      <section
        className="roles-panel__dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="roles-panel-title"
        onKeyDown={(event) =>
          handleRoleDialogKeyDown(event, closeDisabled, onClose)
        }
      >
        <header className="roles-panel__header">
          <h2 id="roles-panel-title">Roles del servidor</h2>
          <button
            ref={closeButton}
            className="roles-panel__secondary"
            type="button"
            disabled={closeDisabled}
            onClick={onClose}
          >
            Cerrar roles
          </button>
        </header>
        {children}
      </section>
    </div>
  );
}

function handleRoleDialogKeyDown(
  event: KeyboardEvent<HTMLElement>,
  closeDisabled: boolean,
  onClose: () => void,
): void {
  if (event.key === 'Escape' && !closeDisabled) {
    event.preventDefault();
    onClose();
    return;
  }
  if (event.key !== 'Tab') return;
  const controls = event.currentTarget.querySelectorAll<HTMLElement>(
    'button:not(:disabled), input:not(:disabled)',
  );
  const first = controls.item(0);
  const last = controls.item(controls.length - 1);
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first?.focus();
  }
}

function RoleCatalog({
  state,
  roles,
  selectedRoleId,
  onSelectRole,
}: {
  state: CatalogState;
  roles: readonly ServerRole[];
  selectedRoleId: string | null;
  onSelectRole: (role: ServerRole) => void;
}) {
  const partial = state.loaded && !state.complete;
  const complete = state.loaded && state.complete;
  return (
    <section
      className="roles-panel__catalog"
      role="region"
      aria-label="Catálogo de roles"
      aria-busy={state.loading || state.loadingMore}
    >
      <h3>Catálogo de roles</h3>
      {state.loading && <RoleMessage message="Cargando roles…" kind="status" />}
      {state.loaded && (
        <RoleMessage
          message={partial ? 'Catálogo parcial.' : 'Catálogo completo.'}
          kind="status"
        />
      )}
      {state.error && <RoleMessage message={state.error.message} />}
      <CatalogRows
        roles={roles}
        complete={complete}
        selectedRoleId={selectedRoleId}
        onSelectRole={onSelectRole}
      />
      <RoleCatalogActions state={state} />
    </section>
  );
}

function CatalogRows({
  roles,
  complete,
  selectedRoleId,
  onSelectRole,
}: {
  roles: readonly ServerRole[];
  complete: boolean;
  selectedRoleId: string | null;
  onSelectRole: (role: ServerRole) => void;
}) {
  if (roles.length > 0) {
    return (
      <ul className="roles-panel__list">
        {roles.map((role) => (
          <li key={role.id} className="roles-panel__role-row">
            <span className="roles-panel__role-name">{role.name}</span>
            <button
              type="button"
              aria-label={`Ver miembros de ${role.name}`}
              aria-pressed={selectedRoleId === role.id}
              onClick={() => onSelectRole(role)}
            >
              Ver miembros
            </button>
          </li>
        ))}
      </ul>
    );
  }
  return complete ? (
    <p className="roles-panel__empty">Todavía no hay roles.</p>
  ) : null;
}

function RoleCatalogActions({ state }: { state: CatalogState }) {
  return (
    <div className="roles-panel__catalog-actions">
      <button
        className="roles-panel__secondary"
        type="button"
        disabled={state.loading || state.loadingMore}
        onClick={() => state.refresh()}
      >
        Actualizar roles
      </button>
      {state.hasMore && (
        <button
          type="button"
          disabled={state.loading || state.loadingMore}
          onClick={() => state.loadMore()}
        >
          {state.loadingMore ? 'Cargando más roles…' : 'Cargar más roles'}
        </button>
      )}
    </div>
  );
}

function RoleMembers({
  state,
  roleName,
}: {
  state: ReturnType<typeof useNamedRoleMembers>;
  roleName: string;
}) {
  const busy = state.loading || state.loadingMore || state.namesLoading;
  return (
    <section
      className="roles-panel__members"
      role="region"
      aria-label="Miembros del rol"
      aria-busy={busy}
    >
      <h3>Miembros de {roleName}</h3>
      <RoleMemberFeedback state={state} />
      <RoleMemberList state={state} />
      <RoleMemberActions state={state} />
    </section>
  );
}

function RoleMemberFeedback({
  state,
}: {
  state: ReturnType<typeof useNamedRoleMembers>;
}) {
  const listingStatus = state.loaded
    ? state.error?.code === 'invalid_cursor' || state.hasMore
      ? 'Lista parcial de miembros.'
      : 'Lista completa de miembros.'
    : undefined;
  return (
    <>
      {state.loading && (
        <RoleMessage message="Cargando miembros…" kind="status" />
      )}
      {listingStatus && <RoleMessage message={listingStatus} kind="status" />}
      {state.stale && (
        <RoleMessage message="Miembros desactualizados." kind="status" />
      )}
      {state.error && <RoleMessage message={state.error.message} />}
      {state.namesLoading && (
        <RoleMessage message="Cargando nombres…" kind="status" />
      )}
      {state.namesError && <RoleMessage message={state.namesError} />}
      {state.loaded && state.members.length === 0 && !state.error && (
        <p className="roles-panel__empty">
          Este rol no tiene miembros asignados
        </p>
      )}
    </>
  );
}

function RoleMemberList({
  state,
}: {
  state: ReturnType<typeof useNamedRoleMembers>;
}) {
  if (!state.members.length) return null;
  return (
    <ul className="roles-panel__member-list">
      {state.members.map((member) => (
        <li key={member.membershipId} className="roles-panel__member-row">
          <span className="roles-panel__member-name">
            {member.displayName ?? 'Nombre no disponible'}
          </span>
          <span>ID de cuenta: {member.userId}</span>
        </li>
      ))}
    </ul>
  );
}

function RoleMemberActions({
  state,
}: {
  state: ReturnType<typeof useNamedRoleMembers>;
}) {
  return (
    <div className="roles-panel__member-actions">
      <button
        className="roles-panel__secondary"
        type="button"
        disabled={state.loading || state.loadingMore}
        onClick={() => state.refresh()}
      >
        Actualizar miembros
      </button>
      {state.hasMore && (
        <button
          type="button"
          disabled={state.loading || state.loadingMore}
          onClick={() => state.loadMore()}
        >
          {state.loadingMore ? 'Cargando más miembros…' : 'Cargar más miembros'}
        </button>
      )}
      {state.loaded && state.members.length > 0 && (
        <button
          className="roles-panel__secondary"
          type="button"
          disabled={state.namesLoading}
          onClick={() => void state.retryNames()}
        >
          Reintentar nombres
        </button>
      )}
    </div>
  );
}

function RoleCreation({
  state,
  field,
}: {
  state: CreationState;
  field: RefObject<HTMLInputElement | null>;
}) {
  return (
    <section className="roles-panel__creation">
      <h3>Crear un rol</h3>
      <p className="roles-panel__hint">
        El servidor decide qué permisos hacen falta para crear roles y confirma
        cada intento.
      </p>
      {state.created && (
        <div className="roles-panel__created">
          <RoleMessage
            message={`Rol ${state.created.name} creado.`}
            kind="status"
          />
          {state.refreshError && (
            <RoleMessage message={state.refreshError.message} />
          )}
          <button type="button" onClick={() => state.reset()}>
            Crear otro rol
          </button>
        </div>
      )}
      <RoleCreateForm state={state} field={field} />
    </section>
  );
}

function RoleCreateForm({
  state,
  field,
}: {
  state: CreationState;
  field: RefObject<HTMLInputElement | null>;
}) {
  const disabled = state.busy || (state.uncertain && !state.acknowledged);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void state.submit();
  };
  return (
    <form className="roles-panel__form" onSubmit={submit}>
      <label htmlFor="role-name">Nombre del rol</label>
      <input
        ref={field}
        id="role-name"
        type="text"
        readOnly={Boolean(state.created) || state.busy}
        value={state.name}
        aria-invalid={Boolean(state.nameError)}
        aria-describedby={state.nameError ? 'role-name-error' : undefined}
        onChange={(event) => state.setName(event.currentTarget.value)}
      />
      {state.nameError && (
        <RoleMessage id="role-name-error" message={state.nameError} />
      )}
      {state.uncertain && !state.created && (
        <label className="roles-panel__acknowledgement">
          <input
            type="checkbox"
            checked={state.acknowledged}
            onChange={(event) =>
              state.setAcknowledged(event.currentTarget.checked)
            }
          />
          Reconozco que puedo crear un rol duplicado
        </label>
      )}
      {state.error && <RoleMessage message={state.error.message} />}
      {!state.created && (
        <button className="servers-primary" type="submit" disabled={disabled}>
          {state.busy ? 'Creando rol…' : 'Crear rol'}
        </button>
      )}
    </form>
  );
}

function RoleMessage({
  id,
  message,
  kind = 'error',
}: {
  id?: string;
  message?: string;
  kind?: 'error' | 'status';
}) {
  if (!message) return null;
  return (
    <p
      id={id}
      className={
        kind === 'status' ? 'roles-panel__status' : 'roles-panel__error'
      }
      role={kind === 'status' ? 'status' : 'alert'}
      aria-live={kind === 'status' ? 'polite' : 'assertive'}
    >
      {message}
    </p>
  );
}
