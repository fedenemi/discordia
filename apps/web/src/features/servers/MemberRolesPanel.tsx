import {
  useActionToastResult,
  getActiveSession,
  subscribeToSession,
  useMemberRoleAssignments,
  useMemberRoleNames,
  useRetainedRoleManagementMembers,
  useRoleCatalog,
  useRoleManagementMembers,
  type MemberPermissionPresentation,
  type MemberRolesAdapter,
  type MemberRoleName,
  type ProfileNamesReader,
  type RolePermission,
  type RolesAdapter,
  type ServerMemberRef,
  type ServerRole,
} from '@discordia/shared';

import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import './roles.css';
import { MemberDirectory } from './MemberDirectory';
import { canChangeMemberRole } from './memberRolePresentation';

export type MemberRolesPanelProps = Readonly<{
  serverId: string;
  adapter: RolesAdapter & MemberRolesAdapter;
  profileNamesReader: ProfileNamesReader;
  onClose: () => void;
  inline?: boolean;
  ownAvatarUrl?: string | null;
}>;

const getSessionKey = () => {
  const identity = getActiveSession()?.identity;
  return identity ? `${identity.userId}\u0000${identity.sessionId}` : null;
};
const getServerSessionKey = () => null;

/** Give each panel owner a new lifetime when protected name or assignment data
 * changes scope. Keying the workspace retires reads and pending local waits even
 * when only the name reader changes; token renewal keeps its logical key stable.
 */
export function MemberRolesPanel(props: MemberRolesPanelProps): ReactElement {
  const sessionKey = useSyncExternalStore(
    subscribeToSession,
    getSessionKey,
    getServerSessionKey,
  );
  const [owner, setOwner] = useState(() => ({
    ...props,
    sessionKey,
    version: 0,
  }));
  if (
    owner.serverId !== props.serverId ||
    owner.adapter !== props.adapter ||
    owner.profileNamesReader !== props.profileNamesReader ||
    owner.sessionKey !== sessionKey
  ) {
    setOwner({ ...props, sessionKey, version: owner.version + 1 });
  }
  return <MemberRolesWorkspace key={owner.version} {...props} />;
}

type RosterState = ReturnType<typeof useRoleManagementMembers>;
type CatalogState = ReturnType<typeof useRoleCatalog>;
type AssignmentState = ReturnType<typeof useMemberRoleAssignments>;
type NameState = ReturnType<typeof useMemberRoleNames>;

function useMemberRolesWorkspaceState(props: MemberRolesPanelProps) {
  const { serverId, adapter, profileNamesReader, onClose } = props;
  const catalog = useRoleCatalog(serverId, adapter);
  const roster = useRoleManagementMembers(serverId, adapter);
  const displayedMembers = useRetainedRoleManagementMembers(roster);
  const names = useMemberRoleNames(
    serverId,
    displayedMembers,
    profileNamesReader,
    adapter,
  );
  const selection = useMemberRoleSelection(displayedMembers, names);
  const assignments = useMemberRoleAssignments(
    serverId,
    selection.membershipId,
    adapter,
  );
  const selectedRole = catalog.roles.find(
    (role) => role.id === selection.roleId,
  );
  const canChange = canChangeMemberRole(
    assignments,
    selection.membershipId,
    selection.name,
    selectedRole,
  );
  const close = useCallback(() => {
    if (!assignments.busy) onClose();
  }, [assignments.busy, onClose]);
  return {
    roster,
    displayedMembers,
    names,
    catalog,
    assignments,
    selectedMembershipId: selection.membershipId,
    selectedRoleId: selection.roleId,
    selectedName: selection.name,
    selectedRole,
    canChange,
    close,
    selectMember: selection.selectMember,
    clearMember: () => selection.selectMember(null),
    selectRole: selection.selectRole,
  };
}

function useMemberRoleSelection(
  members: readonly ServerMemberRef[],
  names: NameState,
) {
  const [selectedMembershipId, setSelectedMembershipId] = useState<
    string | null
  >(null);
  const [roleId, setRoleId] = useState<string | null>(null);
  const membershipIsCurrent = members.some(
    (member) => member.membershipId === selectedMembershipId,
  );
  const membershipId =
    selectedMembershipId &&
    membershipIsCurrent &&
    names.names.has(selectedMembershipId)
      ? selectedMembershipId
      : null;
  const selectMember = useCallback((id: string | null) => {
    setSelectedMembershipId(id);
    setRoleId(null);
  }, []);
  return {
    membershipId,
    roleId,
    name: membershipId ? names.names.get(membershipId) : undefined,
    selectMember,
    selectRole: setRoleId,
  };
}

/** Compose the independently observed role, roster, and assignment sections. */
function MemberRolesWorkspace(props: MemberRolesPanelProps): ReactElement {
  const model = useMemberRolesWorkspaceState(props);
  if (props.inline)
    return <MemberDirectory model={model} ownAvatarUrl={props.ownAvatarUrl} />;
  return (
    <MemberRolesSurface
      inline={props.inline}
      closeDisabled={model.assignments.busy}
      onClose={model.close}
    >
      <MemberList
        roster={model.roster}
        disabled={model.assignments.busy}
        members={model.displayedMembers}
        names={model.names}
        selected={model.selectedMembershipId}
        onSelect={model.selectMember}
      />
      <CatalogSection
        state={model.catalog}
        selectedRoleId={model.selectedRoleId}
        disabled={model.assignments.busy}
        onSelect={model.selectRole}
      />
      <AssignmentSection
        assignments={model.assignments}
        catalog={model.catalog}
        selectedRole={model.selectedRole}
        canChange={model.canChange}
        selectedName={model.selectedName}
        onAssign={() => {
          if (model.canChange && model.selectedRole)
            void model.assignments.assignRole(model.selectedRole.id);
        }}
        onRemove={() => {
          if (model.canChange && model.selectedRole)
            void model.assignments.removeRole(model.selectedRole.id);
        }}
      />
      <PermissionSection
        presentation={model.assignments.permissionPresentation}
      />
      <NameReadState names={model.names} />
    </MemberRolesSurface>
  );
}

export type MemberRolesWorkspaceModel = ReturnType<
  typeof useMemberRolesWorkspaceState
>;

type MemberRolesSurfaceProps = {
  closeDisabled: boolean;
  onClose: () => void;
  children: ReactElement[];
  inline?: boolean;
};

function MemberRolesSurface({
  inline,
  children,
  ...props
}: MemberRolesSurfaceProps) {
  if (inline)
    return (
      <div
        className="member-roles-inline"
        role="region"
        aria-label="Roles de miembros"
      >
        {children}
      </div>
    );
  return <MemberRolesDialog {...props}>{children}</MemberRolesDialog>;
}

/** Disabled buttons can drop browser focus onto BODY. Recover it on each pending
 * transition so keyboard events still reach this modal, including after failures
 * and the authoritative reread. Keep any usable focus already inside the dialog.
 */
function MemberRolesDialog({
  closeDisabled,
  onClose,
  children,
}: MemberRolesSurfaceProps): ReactElement {
  const dialog = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const surface = dialog.current;
    const active = document.activeElement;
    if (surface && (!surface.contains(active) || active?.matches(':disabled')))
      surface.focus();
  }, [closeDisabled]);
  return (
    <div className="roles-panel__backdrop">
      <section
        ref={dialog}
        className="roles-panel__dialog member-roles__dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="member-roles-title"
        tabIndex={-1}
        onKeyDown={(event) => handlePanelKeyDown(event, closeDisabled, onClose)}
      >
        <header className="roles-panel__header">
          <h2 id="member-roles-title">Roles de miembros</h2>
          <button
            className="roles-panel__secondary"
            type="button"
            aria-label="Cerrar roles de miembros"
            disabled={closeDisabled}
            onClick={onClose}
          >
            Cerrar roles de miembros
          </button>
        </header>
        {children}
      </section>
    </div>
  );
}

function handlePanelKeyDown(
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
    'button:not(:disabled),input:not(:disabled),select:not(:disabled),[tabindex="0"]',
  );
  const first = controls.item(0);
  const last = controls.item(controls.length - 1);
  const dialog = event.currentTarget;
  const active = document.activeElement;
  if (controls.length === 0) {
    event.preventDefault();
  } else if (active === dialog) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  } else if (event.shiftKey && active === first) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first?.focus();
  }
}

function MemberReadState({
  state,
}: {
  state: RosterState;
}): ReactElement | null {
  const label = state.loading
    ? 'Cargando miembros…'
    : !state.loaded
      ? ''
      : state.stale
        ? 'Miembros desactualizados; la lista puede estar incompleta.'
        : state.complete
          ? 'Miembros completos.'
          : 'Miembros parciales.';
  if (!label && !state.error) return null;
  return (
    <>
      {label && <PanelStatus>{label}</PanelStatus>}
      {state.error && <PanelError>{state.error.message}</PanelError>}
    </>
  );
}

function MemberList({
  roster,
  members,
  names,
  selected,
  disabled,
  onSelect,
}: {
  roster: RosterState;
  members: readonly ServerMemberRef[];
  names: NameState;
  selected: string | null;
  disabled: boolean;
  onSelect: (membershipId: string) => void;
}): ReactElement {
  return (
    <section
      className="roles-panel__catalog"
      role="group"
      aria-label="Miembros"
    >
      <h3>Miembros</h3>
      <MemberReadState state={roster} />
      <RosterEmptyState roster={roster} members={members} />
      <ul className="roles-panel__list member-roles__list">
        <MemberRows
          members={members}
          names={names}
          selected={selected}
          disabled={disabled}
          onSelect={onSelect}
        />
      </ul>
      <CollectionActions
        refreshLabel="Reintentar miembros"
        refreshVisible={Boolean(roster.error || roster.stale)}
        loadMoreLabel="Cargar más miembros"
        loading={roster.loading}
        loadingMore={roster.loadingMore}
        hasMore={roster.hasMore}
        refresh={roster.refresh}
        loadMore={roster.loadMore}
      />
    </section>
  );
}

function RosterEmptyState({
  roster,
  members,
}: {
  roster: RosterState;
  members: readonly ServerMemberRef[];
}): ReactElement | null {
  if (!roster.loaded || members.length > 0) return null;
  return roster.complete ? (
    <p className="roles-panel__empty">No hay miembros en la lista completa.</p>
  ) : (
    <p className="roles-panel__hint">
      No hay filas en las páginas cargadas; la observación es parcial.
    </p>
  );
}

function MemberRows({
  members,
  names,
  selected,
  disabled,
  onSelect,
}: {
  members: readonly ServerMemberRef[];
  names: NameState;
  selected: string | null;
  disabled: boolean;
  onSelect: (membershipId: string) => void;
}): ReactElement[] {
  return members.map((member) => (
    <MemberRow
      key={member.membershipId}
      member={member}
      names={names}
      selected={selected}
      disabled={disabled}
      onSelect={onSelect}
    />
  ));
}

function MemberRow({
  member,
  names,
  selected,
  disabled,
  onSelect,
}: {
  member: ServerMemberRef;
  names: NameState;
  selected: string | null;
  disabled: boolean;
  onSelect: (membershipId: string) => void;
}) {
  const name = names.names.get(member.membershipId);
  const display = memberDisplayName(name);
  return (
    <li key={member.membershipId}>
      <label className="member-roles__choice">
        <input
          type="radio"
          name="member-roles-member"
          value={member.membershipId}
          aria-label={`${display} ${member.membershipId}`}
          checked={selected === member.membershipId}
          disabled={disabled}
          onChange={() => onSelect(member.membershipId)}
        />
        <span>
          {display}
          {name?.status === 'resolved' && name.customStatus && (
            <small className="member-custom-status">{name.customStatus}</small>
          )}
        </span>
        <small>{member.membershipId}</small>
      </label>
      {(name?.status === 'missing' || name?.status === 'failed') && (
        <button
          type="button"
          className="roles-panel__secondary member-roles__retry"
          aria-label={`Reintentar nombre de ${member.membershipId}`}
          disabled={disabled || names.loading}
          onClick={() => void names.retry(member.membershipId)}
        >
          Reintentar nombre de {member.membershipId}
        </button>
      )}
    </li>
  );
}

function memberDisplayName(name?: MemberRoleName): string {
  return name?.status === 'resolved'
    ? name.displayName
    : name?.status === 'loading'
      ? 'Cargando nombre…'
      : 'Nombre no disponible';
}

function CatalogSection({
  state,
  selectedRoleId,
  disabled,
  onSelect,
}: {
  state: CatalogState;
  selectedRoleId: string | null;
  disabled: boolean;
  onSelect: (roleId: string) => void;
}): ReactElement {
  return (
    <section
      className="roles-panel__catalog"
      role="group"
      aria-label="Catálogo de roles"
      aria-busy={state.loading || state.loadingMore}
    >
      <h3>Catálogo de roles</h3>
      <CatalogReadState state={state} />
      <ul className="roles-panel__list member-roles__list">
        <CatalogRoles
          roles={state.roles}
          selectedRoleId={selectedRoleId}
          disabled={disabled}
          onSelect={onSelect}
        />
      </ul>
      <CollectionActions
        refreshLabel="Reintentar roles"
        refreshVisible={Boolean(state.error)}
        loadMoreLabel="Cargar más roles"
        loading={state.loading}
        loadingMore={state.loadingMore}
        hasMore={state.hasMore}
        refresh={state.refresh}
        loadMore={state.loadMore}
      />
    </section>
  );
}

function CatalogReadState({ state }: { state: CatalogState }): ReactElement {
  const status = state.loading
    ? 'Cargando roles…'
    : state.loaded
      ? state.error
        ? 'Catálogo desactualizado.'
        : state.complete
          ? 'Catálogo completo.'
          : 'Catálogo parcial.'
      : '';
  return (
    <>
      {status && <PanelStatus>{status}</PanelStatus>}
      {state.error && <PanelError>{state.error.message}</PanelError>}
      {state.complete && state.roles.length === 0 && (
        <p className="roles-panel__empty">
          No hay roles en el catálogo completo.
        </p>
      )}
    </>
  );
}

function CatalogRoles({
  roles,
  selectedRoleId,
  disabled,
  onSelect,
}: {
  roles: readonly ServerRole[];
  selectedRoleId: string | null;
  disabled: boolean;
  onSelect: (roleId: string) => void;
}): ReactElement[] {
  return roles.map((role) => (
    <li key={role.id}>
      <label className="member-roles__choice">
        <input
          type="radio"
          name="member-roles-role"
          value={role.id}
          aria-label={roleLabel(role)}
          checked={selectedRoleId === role.id}
          disabled={disabled}
          onChange={() => onSelect(role.id)}
        />
        <span>{roleLabel(role)}</span>
      </label>
    </li>
  ));
}

function CollectionActions({
  refreshLabel,
  refreshVisible,
  loadMoreLabel,
  loading,
  loadingMore,
  hasMore,
  refresh,
  loadMore,
}: {
  refreshLabel: string;
  /** The collection follows live events; a manual read is offered only after a failure. */
  refreshVisible: boolean;
  loadMoreLabel: string;
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  refresh: () => Promise<void> | void;
  loadMore: () => Promise<void> | void;
}): ReactElement {
  return (
    <div className="roles-panel__catalog-actions">
      {refreshVisible && (
        <button
          type="button"
          className="roles-panel__secondary"
          disabled={loading || loadingMore}
          onClick={() => void refresh()}
        >
          {refreshLabel}
        </button>
      )}
      {hasMore && (
        <button
          type="button"
          aria-label={loadMoreLabel}
          disabled={loading || loadingMore}
          onClick={() => void loadMore()}
        >
          {loadingMore
            ? `Cargando ${loadMoreLabel.toLowerCase()}…`
            : loadMoreLabel}
        </button>
      )}
    </div>
  );
}

function AssignmentSection({
  assignments,
  catalog,
  selectedRole,
  canChange,
  selectedName,
  onAssign,
  onRemove,
}: {
  assignments: AssignmentState;
  catalog: CatalogState;
  selectedRole?: ServerRole;
  canChange: boolean;
  selectedName?: MemberRoleName;
  onAssign: () => void;
  onRemove: () => void;
}): ReactElement {
  const assigned = isRoleAssigned(assignments, selectedRole);
  return (
    <section
      className="roles-panel__catalog"
      role="group"
      aria-label="Roles asignados"
      aria-busy={assignments.loading || assignments.loadingMore}
    >
      <h3>Roles asignados</h3>
      <PanelStatus>{assignmentStatus(assignments)}</PanelStatus>
      <AssignedRoleList assignments={assignments} catalog={catalog} />
      <AssignmentFeedback state={assignments} />
      <SelectedMemberNameFeedback name={selectedName} />
      <CollectionActions
        refreshLabel="Reintentar asignaciones"
        refreshVisible={Boolean(
          assignments.error ||
          assignments.refreshError ||
          assignments.uncertain ||
          assignments.stale,
        )}
        loadMoreLabel="Cargar más asignaciones"
        loading={assignments.loading || assignments.busy}
        loadingMore={assignments.loadingMore || assignments.busy}
        hasMore={assignments.hasMore}
        refresh={assignments.refresh}
        loadMore={assignments.loadMore}
      />
      <AssignmentCommands
        canChange={canChange}
        assigned={assigned}
        onAssign={onAssign}
        onRemove={onRemove}
      />
    </section>
  );
}

function isRoleAssigned(
  assignments: AssignmentState,
  role?: ServerRole,
): boolean {
  return Boolean(role && assignments.assignedRoleIds.includes(role.id));
}

function assignmentStatus(assignments: AssignmentState): string {
  if (!assignments.membershipId)
    return 'Seleccioná un miembro para leer sus asignaciones.';
  if (assignments.loading) return 'Cargando asignaciones…';
  if (!assignments.loaded) return 'Todavía no hay una lectura de asignaciones.';
  if (assignments.stale) return 'Roles asignados desactualizados.';
  return assignments.complete
    ? 'Asignaciones completas.'
    : 'Asignaciones parciales.';
}

function AssignedRoleList({
  assignments,
  catalog,
}: {
  assignments: AssignmentState;
  catalog: CatalogState;
}): ReactElement {
  const rolesById = new Map(catalog.roles.map((role) => [role.id, role]));
  if (assignments.assignedRoleIds.length === 0) {
    if (assignments.complete)
      return <p className="roles-panel__empty">Sin roles asignados.</p>;
    if (assignments.loaded)
      return (
        <p className="roles-panel__hint">
          No hay asignaciones en las páginas cargadas; la observación es
          parcial.
        </p>
      );
    return <></>;
  }
  return (
    <ul className="roles-panel__list">
      {assignments.assignedRoleIds.map((roleId) => {
        const role = rolesById.get(roleId);
        return (
          <li key={roleId}>
            {role ? roleLabel(role) : `${roleId} (sin resolver)`}
          </li>
        );
      })}
    </ul>
  );
}

function SelectedMemberNameFeedback({
  name,
}: {
  name?: MemberRoleName;
}): ReactElement | null {
  if (!name || name.status === 'resolved' || name.status === 'loading')
    return null;
  return (
    <PanelError>
      Resolvé el nombre del miembro antes de cambiar sus roles.
    </PanelError>
  );
}

function AssignmentCommands({
  canChange,
  assigned,
  onAssign,
  onRemove,
}: {
  canChange: boolean;
  assigned: boolean;
  onAssign: () => void;
  onRemove: () => void;
}): ReactElement {
  return (
    <div className="roles-panel__catalog-actions">
      <button
        type="button"
        disabled={!canChange || assigned}
        onClick={onAssign}
      >
        Asignar rol
      </button>
      <button
        type="button"
        className="roles-panel__secondary"
        disabled={!canChange || !assigned}
        onClick={onRemove}
      >
        Quitar rol
      </button>
    </div>
  );
}

function AssignmentFeedback({
  state,
}: {
  state: AssignmentState;
}): ReactElement {
  useActionToastResult(
    state.lastMutation,
    state.lastMutation?.assigned
      ? 'Cambio confirmado: asignación de rol.'
      : 'Cambio confirmado: retiro de rol.',
  );
  return (
    <>
      {state.uncertain && (
        <PanelStatus>
          El resultado del cambio es incierto. Actualizá las asignaciones para
          revisar el estado; no se repetirá la mutación.
        </PanelStatus>
      )}
      {state.error && <PanelError>{state.error.message}</PanelError>}
      {state.mutationError && (
        <PanelError>{state.mutationError.message}</PanelError>
      )}
      {state.refreshError && (
        <PanelError>{state.refreshError.message}</PanelError>
      )}
    </>
  );
}

const permissions: Record<RolePermission, string> = {
  administrator: 'Administrador',
  ban_members: 'Banear miembros',
  connect_voice: 'Conectarse a voz',
  create_invites: 'Crear invitaciones',
  manage_channels: 'Gestionar canales',
  manage_emojis: 'Gestionar emojis',
  add_reactions: 'Reaccionar a mensajes',
  manage_messages: 'Gestionar mensajes',
  manage_roles: 'Gestionar roles',
  mention_everyone: 'Mencionar roles y a todos',
  send_messages: 'Enviar mensajes',
  speak: 'Hablar',
  view_channels: 'Ver canales',
};
const eligibilityKeys = [
  'ban_members',
  'connect_voice',
  'create_invites',
  'manage_channels',
  'manage_messages',
  'manage_roles',
  'send_messages',
  'speak',
  'view_channels',
] as const;

function PermissionSection({
  presentation,
}: {
  presentation?: MemberPermissionPresentation;
}): ReactElement {
  return (
    <section
      className="roles-panel__catalog"
      role="group"
      aria-label="Permisos del servidor"
    >
      <h3>Permisos del servidor</h3>
      {presentation ? (
        <PermissionDetails presentation={presentation} />
      ) : (
        <p className="roles-panel__hint">
          Seleccioná un miembro y cargá sus asignaciones para ver la
          presentación de Servers.
        </p>
      )}
    </section>
  );
}

function PermissionDetails({
  presentation,
}: {
  presentation: MemberPermissionPresentation;
}): ReactElement {
  return (
    <>
      <PermissionIdentity presentation={presentation} />
      <PermissionEligibility presentation={presentation} />
      <PermissionRestrictions presentation={presentation} />
    </>
  );
}

function PermissionIdentity({
  presentation,
}: {
  presentation: MemberPermissionPresentation;
}): ReactElement {
  const grants =
    presentation.explicitGrants
      .map((permission) => permissions[permission])
      .join(', ') || 'ninguna';
  return (
    <>
      <p className="roles-panel__hint">
        Presentación a nivel del servidor. No autoriza otra operación.
      </p>
      <p>Propietario: {presentation.isOwner ? 'sí' : 'no'}.</p>
      <p>Administrador: {presentation.isAdministrator ? 'sí' : 'no'}.</p>
      <p>Concesiones explícitas: {grants}.</p>
    </>
  );
}

function PermissionEligibility({
  presentation,
}: {
  presentation: MemberPermissionPresentation;
}): ReactElement {
  return (
    <ul className="roles-panel__list">
      {eligibilityKeys.map((permission) => {
        const restricted = presentation.restrictedPermissions.includes(
          permission as 'send_messages' | 'speak',
        );
        return (
          <li key={permission}>
            {permissions[permission]}:{' '}
            {presentation.eligibility[permission]
              ? 'permitido'
              : 'no permitido'}
            {restricted ? '; restringido' : ''}.
          </li>
        );
      })}
    </ul>
  );
}

function PermissionRestrictions({
  presentation,
}: {
  presentation: MemberPermissionPresentation;
}): ReactElement {
  const restrictions =
    presentation.restrictedPermissions
      .map((permission) => permissions[permission])
      .join(', ') || 'ninguna';
  return (
    <>
      <p>Restricciones activas: {restrictions}.</p>
      <p>Silencio hasta: {presentation.muteExpiresAt ?? 'sin vencimiento'}.</p>
      <p>Evaluado en: {presentation.evaluatedAt}.</p>
    </>
  );
}

function NameReadState({ names }: { names: NameState }): ReactElement | null {
  const unresolved = [...names.names.values()].some(
    (name) => name.status === 'missing' || name.status === 'failed',
  );
  if (names.loading)
    return <PanelStatus>Cargando nombres de miembros…</PanelStatus>;
  if (unresolved)
    return (
      <PanelError>
        El nombre de algunos miembros no está disponible. Podés reintentar cada
        nombre.
      </PanelError>
    );
  return null;
}

function PanelStatus({ children }: { children: ReactNode }): ReactElement {
  return (
    <p className="roles-panel__status" role="status" aria-live="polite">
      {children}
    </p>
  );
}

function PanelError({ children }: { children: ReactNode }): ReactElement {
  return (
    <p className="roles-panel__error" role="alert" aria-live="assertive">
      {children}
    </p>
  );
}

function roleLabel(role: ServerRole): string {
  return `${role.name} (posición ${role.hierarchyPosition})`;
}
