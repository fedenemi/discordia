import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { MotionModal as Modal } from '../../components/ui/MotionModal';
import {
  getActiveSession,
  subscribeToSession,
  useMemberRoleAssignments,
  useMemberRoleNames,
  useRetainedRoleManagementMembers,
  useRoleCatalog,
  useRoleManagementMembers,
  type MemberPermissionPresentation,
  type MemberRoleName,
  type MemberRolesAdapter,
  type ProfileNamesReader,
  type RolePermission,
  type RolesAdapter,
  type ServerMemberRef,
  type ServerRole,
} from '@discordia/shared';
import {
  useCallback,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { ServerButton } from './ServerControls';
import { rolesPanelStyles as styles } from './rolesPanel.styles';

export type MemberRolesPanelProps = Readonly<{
  serverId: string;
  adapter: RolesAdapter & MemberRolesAdapter;
  profileNamesReader: ProfileNamesReader;
  onClose: () => void;
}>;

const getSessionKey = () => {
  const identity = getActiveSession()?.identity;
  return identity ? `${identity.userId}\u0000${identity.sessionId}` : null;
};
const getServerSessionKey = () => null;

/** Retire every panel read when the server, adapter, name reader, or logical
 * login changes. A token renewal preserves the identity key and open selection.
 */
export function MemberRolesPanel(props: MemberRolesPanelProps): ReactElement {
  const sessionKey = useSyncExternalStore(
    subscribeToSession,
    getSessionKey,
    getServerSessionKey,
  );
  const [owner, setOwner] = useState(() => ({ ...props, sessionKey, version: 0 }));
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
  const assignments = useMemberRoleAssignments(serverId, selection.membershipId, adapter);
  const selectedRole = catalog.roles.find(role => role.id === selection.roleId);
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
    selectRole: selection.selectRole,
  };
}

function useMemberRoleSelection(members: readonly ServerMemberRef[], names: NameState) {
  const [selectedMembershipId, setSelectedMembershipId] = useState<string | null>(null);
  const [roleId, setRoleId] = useState<string | null>(null);
  const membershipIsCurrent = members.some(
    member => member.membershipId === selectedMembershipId,
  );
  const membershipId =
    selectedMembershipId && membershipIsCurrent && names.names.has(selectedMembershipId)
      ? selectedMembershipId
      : null;
  const selectMember = useCallback((id: string) => {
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

function canChangeMemberRole(
  assignments: AssignmentState,
  membershipId: string | null,
  name: MemberRoleName | undefined,
  role: ServerRole | undefined,
): boolean {
  return Boolean(
    name?.status === 'resolved' &&
    role &&
    assignments.membershipId === membershipId &&
    assignments.loaded &&
    assignments.complete &&
    !assignments.stale &&
    !assignments.busy &&
    !assignments.error &&
    !assignments.refreshError,
  );
}

/** Shared serializes commands and Servers supplies permission truth. */
function MemberRolesWorkspace(props: MemberRolesPanelProps): ReactElement {
  const model = useMemberRolesWorkspaceState(props);
  return (
    <MemberRolesModal closeDisabled={model.assignments.busy} onClose={model.close}>
      <MemberList
        roster={model.roster}
        members={model.displayedMembers}
        names={model.names}
        selected={model.selectedMembershipId}
        disabled={model.assignments.busy}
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
        selectedName={model.selectedName}
        canChange={model.canChange}
        onAssign={() => {
          if (model.canChange && model.selectedRole)
            void model.assignments.assignRole(model.selectedRole.id);
        }}
        onRemove={() => {
          if (model.canChange && model.selectedRole)
            void model.assignments.removeRole(model.selectedRole.id);
        }}
      />
      <PermissionSection presentation={model.assignments.permissionPresentation} />
      <NameReadState names={model.names} />
    </MemberRolesModal>
  );
}

function MemberRolesModal({
  closeDisabled,
  onClose,
  children,
}: {
  closeDisabled: boolean;
  onClose: () => void;
  children: ReactElement[];
}): ReactElement {
  return (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (!closeDisabled) onClose();
      }}>
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <View style={styles.dialog}>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.scrollContent}>
            <View style={[styles.heading, styles.memberHeading]}>
              <Text accessibilityRole="header" style={styles.title}>
                Roles de miembros
              </Text>
              <ServerButton
                title="Cerrar roles de miembros"
                accessibilityLabel="Cerrar roles de miembros"
                disabled={closeDisabled}
                onPress={onClose}
              />
            </View>
            {children}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function MemberReadState({ state }: { state: RosterState }): ReactElement | null {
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
      {label ? <PanelStatus>{label}</PanelStatus> : null}
      {state.error ? <PanelError>{state.error.message}</PanelError> : null}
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
    <View accessibilityLabel="Miembros" style={styles.memberSection}>
      <Text accessibilityRole="header" style={styles.subtitle}>
        Miembros
      </Text>
      <MemberReadState state={roster} />
      <RosterEmptyState roster={roster} members={members} />
      <View style={styles.managementMemberList}>
        <MemberRows
          members={members}
          names={names}
          selected={selected}
          disabled={disabled}
          onSelect={onSelect}
        />
      </View>
      <CollectionActions
        refreshLabel="Actualizar miembros"
        loadMoreLabel="Cargar más miembros"
        loading={roster.loading}
        loadingMore={roster.loadingMore}
        hasMore={roster.hasMore}
        refresh={roster.refresh}
        loadMore={roster.loadMore}
      />
    </View>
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
    <Text style={styles.empty}>No hay miembros en la lista completa.</Text>
  ) : (
    <Text style={styles.hint}>
      No hay filas en las páginas cargadas; la observación es parcial.
    </Text>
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
  return members.map(member => {
    const name = names.names.get(member.membershipId);
    const display = memberDisplayName(name);
    return (
      <View key={member.membershipId} style={styles.managementMemberRow}>
        <Pressable
          accessibilityRole="radio"
          accessibilityLabel={`${display} ${member.membershipId}`}
          accessibilityState={{
            checked: selected === member.membershipId,
            disabled,
          }}
          disabled={disabled}
          onPress={() => onSelect(member.membershipId)}
          style={({ pressed }) => [
            styles.memberChoice,
            pressed && styles.pressed,
            disabled && styles.disabled,
          ]}>
          <Text style={styles.choiceText}>
            {selected === member.membershipId ? '◉' : '○'} {display}
          </Text>
          <Text style={styles.memberId}>{member.membershipId}</Text>
        </Pressable>
        {(name?.status === 'missing' || name?.status === 'failed') && (
          <ServerButton
            title={`Reintentar nombre de ${member.membershipId}`}
            accessibilityLabel={`Reintentar nombre de ${member.membershipId}`}
            disabled={disabled || names.loading}
            onPress={() => void names.retry(member.membershipId)}
          />
        )}
      </View>
    );
  });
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
    <View accessibilityLabel="Catálogo de roles" style={styles.section}>
      <Text accessibilityRole="header" style={styles.subtitle}>
        Catálogo de roles
      </Text>
      <CatalogReadState state={state} />
      <View style={styles.managementMemberList}>
        <CatalogRoles
          roles={state.roles}
          selectedRoleId={selectedRoleId}
          disabled={disabled}
          onSelect={onSelect}
        />
      </View>
      <CollectionActions
        refreshLabel="Actualizar roles"
        loadMoreLabel="Cargar más roles"
        loading={state.loading}
        loadingMore={state.loadingMore}
        hasMore={state.hasMore}
        refresh={state.refresh}
        loadMore={state.loadMore}
      />
    </View>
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
      {status ? <PanelStatus>{status}</PanelStatus> : null}
      {state.error ? <PanelError>{state.error.message}</PanelError> : null}
      {state.complete && state.roles.length === 0 ? (
        <Text style={styles.empty}>No hay roles en el catálogo completo.</Text>
      ) : null}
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
  return roles.map(role => (
    <Pressable
      key={role.id}
      accessibilityRole="radio"
      accessibilityLabel={roleLabel(role)}
      accessibilityState={{ checked: selectedRoleId === role.id, disabled }}
      disabled={disabled}
      onPress={() => onSelect(role.id)}
      style={({ pressed }) => [
        styles.memberChoice,
        pressed && styles.pressed,
        disabled && styles.disabled,
      ]}>
      <Text style={styles.choiceText}>
        {selectedRoleId === role.id ? '◉' : '○'} {roleLabel(role)}
      </Text>
    </Pressable>
  ));
}

function CollectionActions({
  refreshLabel,
  loadMoreLabel,
  loading,
  loadingMore,
  hasMore,
  refresh,
  loadMore,
}: {
  refreshLabel: string;
  loadMoreLabel: string;
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  refresh: () => Promise<void> | void;
  loadMore: () => Promise<void> | void;
}): ReactElement {
  return (
    <View style={styles.actions}>
      <ServerButton
        title={refreshLabel}
        accessibilityLabel={refreshLabel}
        disabled={loading || loadingMore}
        onPress={() => void refresh()}
      />
      {hasMore ? (
        <ServerButton
          title={
            loadingMore
              ? `Cargando más ${loadMoreLabel.replace('Cargar más ', '').toLowerCase()}…`
              : loadMoreLabel
          }
          accessibilityLabel={loadMoreLabel}
          disabled={loading || loadingMore}
          onPress={() => void loadMore()}
        />
      ) : null}
    </View>
  );
}

function AssignmentSection({
  assignments,
  catalog,
  selectedRole,
  selectedName,
  canChange,
  onAssign,
  onRemove,
}: {
  assignments: AssignmentState;
  catalog: CatalogState;
  selectedRole?: ServerRole;
  selectedName?: MemberRoleName;
  canChange: boolean;
  onAssign: () => void;
  onRemove: () => void;
}): ReactElement {
  const assigned = Boolean(
    selectedRole && assignments.assignedRoleIds.includes(selectedRole.id),
  );
  return (
    <View accessibilityLabel="Roles asignados" style={styles.section}>
      <Text accessibilityRole="header" style={styles.subtitle}>
        Roles asignados
      </Text>
      <PanelStatus>{assignmentStatus(assignments)}</PanelStatus>
      <AssignedRoleList assignments={assignments} catalog={catalog} />
      <AssignmentFeedback state={assignments} />
      <SelectedMemberNameFeedback name={selectedName} />
      <CollectionActions
        refreshLabel="Actualizar asignaciones"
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
    </View>
  );
}

function assignmentStatus(assignments: AssignmentState): string {
  if (!assignments.membershipId)
    return 'Seleccioná un miembro para leer sus asignaciones.';
  if (assignments.loading) return 'Cargando asignaciones…';
  if (!assignments.loaded) return 'Todavía no hay una lectura de asignaciones.';
  if (assignments.stale) return 'Roles asignados desactualizados.';
  return assignments.complete ? 'Asignaciones completas.' : 'Asignaciones parciales.';
}

function AssignedRoleList({
  assignments,
  catalog,
}: {
  assignments: AssignmentState;
  catalog: CatalogState;
}): ReactElement {
  const rolesById = new Map(catalog.roles.map(role => [role.id, role]));
  if (assignments.assignedRoleIds.length === 0) {
    if (assignments.complete)
      return <Text style={styles.empty}>Sin roles asignados.</Text>;
    if (assignments.loaded)
      return (
        <Text style={styles.hint}>
          No hay asignaciones en las páginas cargadas; la observación es parcial.
        </Text>
      );
    return <></>;
  }
  return (
    <View style={styles.managementMemberList}>
      {assignments.assignedRoleIds.map(roleId => {
        const role = rolesById.get(roleId);
        return (
          <Text key={roleId} style={styles.roleRow}>
            {role ? roleLabel(role) : `${roleId} (sin resolver)`}
          </Text>
        );
      })}
    </View>
  );
}

function SelectedMemberNameFeedback({
  name,
}: {
  name?: MemberRoleName;
}): ReactElement | null {
  if (!name || name.status === 'resolved' || name.status === 'loading') return null;
  return (
    <PanelError>Resolvé el nombre del miembro antes de cambiar sus roles.</PanelError>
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
    <View style={styles.actions}>
      <ServerButton
        title="Asignar rol"
        accessibilityLabel="Asignar rol"
        primary
        disabled={!canChange || assigned}
        onPress={onAssign}
      />
      <ServerButton
        title="Quitar rol"
        accessibilityLabel="Quitar rol"
        disabled={!canChange || !assigned}
        onPress={onRemove}
      />
    </View>
  );
}

function AssignmentFeedback({ state }: { state: AssignmentState }): ReactElement {
  return (
    <>
      {state.lastMutation ? (
        <PanelStatus>
          Cambio confirmado: {state.lastMutation.assigned ? 'asignación' : 'retiro'} de
          rol.
        </PanelStatus>
      ) : null}
      {state.uncertain ? (
        <PanelStatus>
          El resultado del cambio es incierto. Actualizá las asignaciones para revisar el
          estado; no se repetirá la mutación.
        </PanelStatus>
      ) : null}
      {state.error ? <PanelError>{state.error.message}</PanelError> : null}
      {state.mutationError ? (
        <PanelError>{state.mutationError.message}</PanelError>
      ) : null}
      {state.refreshError ? <PanelError>{state.refreshError.message}</PanelError> : null}
    </>
  );
}

const permissions = {
  administrator: 'Administrador',
  ban_members: 'Banear miembros',
  connect_voice: 'Conectarse a voz',
  create_invites: 'Crear invitaciones',
  manage_channels: 'Gestionar canales',
  manage_messages: 'Gestionar mensajes',
  manage_roles: 'Gestionar roles',
  send_messages: 'Enviar mensajes',
  speak: 'Hablar',
  view_channels: 'Ver canales',
} satisfies Record<RolePermission, string>;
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
    <View accessibilityLabel="Permisos del servidor" style={styles.section}>
      <Text accessibilityRole="header" style={styles.subtitle}>
        Permisos del servidor
      </Text>
      {presentation ? (
        <PermissionDetails presentation={presentation} />
      ) : (
        <Text style={styles.hint}>
          Seleccioná un miembro y cargá sus asignaciones para ver la presentación de
          Servers.
        </Text>
      )}
    </View>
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
    presentation.explicitGrants.map(permission => permissions[permission]).join(', ') ||
    'ninguna';
  return (
    <>
      <Text style={styles.hint}>
        Presentación a nivel del servidor. No autoriza otra operación.
      </Text>
      <Text style={styles.text}>Propietario: {presentation.isOwner ? 'sí' : 'no'}.</Text>
      <Text style={styles.text}>
        Administrador: {presentation.isAdministrator ? 'sí' : 'no'}.
      </Text>
      <Text style={styles.text}>Concesiones explícitas: {grants}.</Text>
    </>
  );
}

function PermissionEligibility({
  presentation,
}: {
  presentation: MemberPermissionPresentation;
}): ReactElement {
  return (
    <View style={styles.permissionList}>
      {eligibilityKeys.map(permission => {
        const restricted =
          permission === 'send_messages' || permission === 'speak'
            ? presentation.restrictedPermissions.includes(permission)
            : false;
        return (
          <Text key={permission} style={styles.text}>
            {permissions[permission]}:{' '}
            {presentation.eligibility[permission] ? 'permitido' : 'no permitido'}
            {restricted ? '; restringido' : ''}.
          </Text>
        );
      })}
    </View>
  );
}

function PermissionRestrictions({
  presentation,
}: {
  presentation: MemberPermissionPresentation;
}): ReactElement {
  const restrictions =
    presentation.restrictedPermissions
      .map(permission => permissions[permission])
      .join(', ') || 'ninguna';
  return (
    <>
      <Text style={styles.text}>Restricciones activas: {restrictions}.</Text>
      <Text style={styles.text}>
        Silencio hasta: {presentation.muteExpiresAt ?? 'sin vencimiento'}.
      </Text>
      <Text style={styles.text}>Evaluado en: {presentation.evaluatedAt}.</Text>
    </>
  );
}

function NameReadState({ names }: { names: NameState }): ReactElement | null {
  const unresolved = [...names.names.values()].some(
    name => name.status === 'missing' || name.status === 'failed',
  );
  if (names.loading) return <PanelStatus>Cargando nombres de miembros…</PanelStatus>;
  return unresolved ? (
    <PanelError>
      El nombre de algunos miembros no está disponible. Podés reintentar cada nombre.
    </PanelError>
  ) : null;
}

function PanelStatus({ children }: { children: ReactNode }): ReactElement {
  return (
    <Text accessibilityLiveRegion="polite" style={styles.status}>
      {children}
    </Text>
  );
}

function PanelError({ children }: { children: ReactNode }): ReactElement {
  return (
    <Text
      accessibilityRole="alert"
      accessibilityLiveRegion="assertive"
      style={styles.error}>
      {children}
    </Text>
  );
}

function roleLabel(role: ServerRole): string {
  return `${role.name} (posición ${role.hierarchyPosition})`;
}
