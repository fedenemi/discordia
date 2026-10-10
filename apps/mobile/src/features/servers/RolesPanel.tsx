import { useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  mergeRoleCatalog,
  useAuthSession,
  useCreateRole,
  useNamedRoleMembers,
  useRoleCatalog,
  useRolePermissionEditor,
  type RoleError,
  type ProfileNamesReader,
  type RoleMembersAdapter,
  type RolesAdapter,
  type ServerRole,
} from '@discordia/shared';
import {
  mobileRoleMemberNamesReader,
  mobileRolesAdapter,
} from '../../core/mobileRolesAdapter';
import { RolePermissionCatalog } from './RolePermissionCatalog';
import { ServerButton } from './ServerControls';
import { rolesPanelStyles as styles } from './rolesPanel.styles';

type Props = Readonly<{
  serverId: string;
  adapter?: RolesAdapter & RoleMembersAdapter;
  /** Tests may inject a deterministic reader; production uses the stable Gateway reader. */
  namesReader?: ProfileNamesReader;
}>;
type WorkspaceProps = Readonly<{
  serverId: string;
  adapter: RolesAdapter & RoleMembersAdapter;
  namesReader?: ProfileNamesReader;
  open: boolean;
  onClose: () => void;
}>;
type CatalogState = ReturnType<typeof useRoleCatalog>;
type CreationState = ReturnType<typeof useCreateRole>;
type PermissionEditor = ReturnType<typeof useRolePermissionEditor>;
type RoleSelection = Readonly<{ roleId: string; name: string }>;
type ScopedSelection = Readonly<{
  scope: string;
  selection: RoleSelection | null;
}>;

export function RolesPanel({
  serverId,
  adapter = mobileRolesAdapter,
  namesReader = mobileRoleMemberNamesReader,
}: Props) {
  const { session } = useAuthSession();
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  const [adapterIdentity, setAdapterIdentity] = useState({ adapter, version: 0 });
  if (adapterIdentity.adapter !== adapter) {
    setAdapterIdentity({ adapter, version: adapterIdentity.version + 1 });
  }
  const workspaceKey = [
    serverId,
    session?.identity.userId ?? 'signed-out',
    session?.identity.sessionId ?? 'signed-out',
    adapterIdentity.version,
  ].join(':');
  const show = () => {
    setOpened(true);
    setOpen(true);
  };
  return (
    <View style={styles.entry}>
      <ServerButton title="Roles" accessibilityLabel="Roles" onPress={show} />
      {opened && (
        <RolesWorkspace
          key={workspaceKey}
          serverId={serverId}
          adapter={adapter}
          namesReader={namesReader}
          open={open}
          onClose={() => setOpen(false)}
        />
      )}
    </View>
  );
}

/**
 * Retain this hook owner after closing the Modal so an uncertain POST stays
 * guarded until explicit acknowledgement. A created row augments independent
 * catalog pages without changing their cursor, and disappears with terminal
 * access loss so a cached create response cannot resurrect hidden data.
 */
function RolesWorkspace({
  serverId,
  adapter,
  namesReader = mobileRoleMemberNamesReader,
  open,
  onClose,
}: WorkspaceProps) {
  const selection = useRoleSelection(serverId, open);
  const { catalog, creation, accessError, members, roles, editor } = useRoleWorkspaceData(
    serverId,
    selection.roleId,
    adapter,
    namesReader,
  );
  const selected = selection.selected;
  const selectedRoleName = selected
    ? (roles.find(role => role.id === selected.roleId)?.name ?? selected.name)
    : undefined;
  if (!open) return null;
  return (
    <RolesWorkspaceModal
      catalog={catalog}
      creation={creation}
      roles={roles}
      selectedRoleId={selection.roleId}
      onSelectRole={selection.select}
      members={members}
      selectedRoleName={selectedRoleName}
      accessError={accessError}
      editor={editor}
      onClose={() => {
        selection.clear();
        onClose();
      }}
    />
  );
}

function useRoleSelection(serverId: string, open: boolean) {
  const { session } = useAuthSession();
  const selectionScope = `${serverId}\u0000${session?.identity.userId ?? ''}\u0000${session?.identity.sessionId ?? ''}`;
  const [selectionState, setSelectionState] = useState<ScopedSelection>(() => ({
    scope: selectionScope,
    selection: null,
  }));
  if (selectionState.scope !== selectionScope) {
    setSelectionState({ scope: selectionScope, selection: null });
  }
  const selected = selectionState.selection;
  return {
    selected,
    roleId: open ? (selected?.roleId ?? null) : null,
    select: (role: ServerRole) =>
      setSelectionState({
        scope: selectionScope,
        selection: { roleId: role.id, name: role.name },
      }),
    clear: () => setSelectionState({ scope: selectionScope, selection: null }),
  };
}

function useRoleWorkspaceData(
  serverId: string,
  roleId: string | null,
  adapter: RolesAdapter & RoleMembersAdapter,
  namesReader: ProfileNamesReader,
) {
  const catalog = useRoleCatalog(serverId, adapter);
  const creation = useCreateRole(serverId, adapter, () => catalog.refresh());
  const availableRoles = mergeRoleCatalog(catalog.roles, creation.created);
  const editor = useRolePermissionEditor({
    adapter,
    catalog,
    roles: availableRoles,
    creationBusy: creation.busy,
  });
  const catalogLost = isCatalogAccessLoss(catalog.error);
  const createLost =
    creation.error?.code === 'session_expired' || creation.error?.code === 'unavailable';
  const editingLost =
    editor.accessError?.code === 'session_expired' ||
    editor.accessError?.code === 'unavailable';
  const accessError = catalogLost
    ? catalog.error
    : createLost
      ? creation.error
      : editingLost
        ? editor.accessError
        : undefined;
  // Terminal access loss retires member work and hides its observations too.
  const members = useNamedRoleMembers(
    serverId,
    accessError ? null : roleId,
    adapter,
    namesReader,
  );
  const roles = accessError ? [] : availableRoles;
  return { catalog, creation, accessError, members, roles, editor };
}

function isCatalogAccessLoss(error?: RoleError): boolean {
  return (
    error?.code === 'session_expired' ||
    error?.code === 'forbidden' ||
    error?.code === 'unavailable'
  );
}

type RolesWorkspaceModalProps = {
  catalog: CatalogState;
  creation: CreationState;
  roles: readonly ServerRole[];
  selectedRoleId: string | null;
  onSelectRole: (role: ServerRole) => void;
  members: ReturnType<typeof useNamedRoleMembers>;
  selectedRoleName?: string;
  accessError?: RoleError;
  editor: PermissionEditor;
  onClose: () => void;
};

function RolesWorkspaceModal(props: RolesWorkspaceModalProps) {
  return (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (!props.creation.busy && (!props.editor.busy || props.accessError)) {
          props.onClose();
        }
      }}>
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <View style={styles.dialog}>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.scrollContent}>
            <RolesWorkspaceContent {...props} />
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function RolesWorkspaceContent({
  catalog,
  creation,
  roles,
  selectedRoleId,
  onSelectRole,
  members,
  selectedRoleName,
  accessError,
  editor,
  onClose,
}: RolesWorkspaceModalProps) {
  const closeDisabled = creation.busy || (editor.busy && !accessError);
  return (
    <>
      <RolesDialogHeader busy={closeDisabled} onClose={onClose} />
      {accessError ? (
        <RoleFeedback message={accessError.message} />
      ) : (
        <>
          <RolePermissionCatalog
            catalog={catalog}
            roles={roles}
            editor={editor}
            visible
            selectedMemberRoleId={selectedRoleId}
            onSelectMembers={onSelectRole}
          />
          {selectedRoleId && selectedRoleName && (
            <RoleMembers state={members} roleName={selectedRoleName} />
          )}
          <RoleCreation state={creation} permissionBusy={editor.busy} />
        </>
      )}
    </>
  );
}

function RolesDialogHeader({ busy, onClose }: { busy: boolean; onClose: () => void }) {
  return (
    <View style={styles.heading}>
      <Text accessibilityRole="header" style={styles.title}>
        Roles del servidor
      </Text>
      <ServerButton
        title="Cerrar roles"
        accessibilityLabel="Cerrar roles"
        disabled={busy}
        onPress={onClose}
      />
    </View>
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
    <View
      accessibilityLabel="Miembros del rol"
      accessibilityState={{ busy }}
      style={styles.section}>
      <Text accessibilityRole="header" style={styles.subtitle}>
        Miembros de {roleName}
      </Text>
      <RoleMemberFeedback state={state} />
      <RoleMemberList state={state} />
      <RoleMemberActions state={state} />
    </View>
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
      {state.loading && <RoleFeedback message="Cargando miembros…" status />}
      {listingStatus && <RoleFeedback message={listingStatus} status />}
      {state.stale && <RoleFeedback message="Miembros desactualizados." status />}
      {state.error && <RoleFeedback message={state.error.message} />}
      {state.namesLoading && <RoleFeedback message="Cargando nombres…" status />}
      {state.namesError && <RoleFeedback message={state.namesError} />}
      {state.loaded && state.members.length === 0 && !state.error && (
        <Text style={styles.empty}>Este rol no tiene miembros asignados</Text>
      )}
    </>
  );
}

function RoleMemberList({ state }: { state: ReturnType<typeof useNamedRoleMembers> }) {
  if (!state.members.length) return null;
  return (
    <View style={styles.memberList}>
      {state.members.map(member => (
        <View key={member.membershipId} style={styles.memberRow}>
          <Text style={styles.memberName}>
            {member.displayName ?? 'Nombre no disponible'}
          </Text>
          <Text style={styles.text}>ID de cuenta: {member.userId}</Text>
        </View>
      ))}
    </View>
  );
}

function RoleMemberActions({ state }: { state: ReturnType<typeof useNamedRoleMembers> }) {
  return (
    <View style={styles.actions}>
      <ServerButton
        title="Actualizar miembros"
        disabled={state.loading || state.loadingMore}
        onPress={() => state.refresh()}
      />
      {state.hasMore && (
        <ServerButton
          title={state.loadingMore ? 'Cargando más miembros…' : 'Cargar más miembros'}
          disabled={state.loading || state.loadingMore}
          onPress={() => state.loadMore()}
        />
      )}
      {state.loaded && state.members.length > 0 && (
        <ServerButton
          title="Reintentar nombres"
          disabled={state.namesLoading}
          onPress={() => void state.retryNames()}
        />
      )}
    </View>
  );
}

function RoleCreation({
  state,
  permissionBusy,
}: {
  state: CreationState;
  permissionBusy: boolean;
}) {
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.subtitle}>
        Crear un rol
      </Text>
      <Text style={styles.hint}>
        El servidor decide qué permisos hacen falta para crear roles y confirma cada
        intento.
      </Text>
      {state.created && <RoleCreated state={state} permissionBusy={permissionBusy} />}
      <RoleCreateForm state={state} permissionBusy={permissionBusy} />
    </View>
  );
}

function RoleCreated({
  state,
  permissionBusy,
}: {
  state: CreationState;
  permissionBusy: boolean;
}) {
  return (
    <View style={styles.created}>
      <RoleFeedback message={`Rol ${state.created?.name} creado.`} status />
      {state.refreshError && <RoleFeedback message={state.refreshError.message} />}
      <ServerButton
        title="Crear otro rol"
        disabled={permissionBusy}
        onPress={() => state.reset()}
      />
    </View>
  );
}

function RoleCreateForm({
  state,
  permissionBusy,
}: {
  state: CreationState;
  permissionBusy: boolean;
}) {
  const disabled =
    permissionBusy || state.busy || (state.uncertain && !state.acknowledged);
  return (
    <View style={styles.created}>
      <TextInput
        accessibilityLabel="Nombre del rol"
        autoCapitalize="none"
        autoCorrect={false}
        editable={!state.created && !state.busy && !permissionBusy}
        returnKeyType="done"
        style={styles.input}
        value={state.name}
        accessibilityHint={state.nameError}
        onChangeText={state.setName}
        onSubmitEditing={() => {
          if (!disabled) void state.submit();
        }}
      />
      {state.nameError && <RoleFeedback message={state.nameError} />}
      {state.uncertain && (
        <RoleAcknowledgement state={state} disabled={permissionBusy || state.busy} />
      )}
      {state.error && <RoleFeedback message={state.error.message} />}
      {!state.created && (
        <ServerButton
          title={state.busy ? 'Creando rol…' : 'Crear rol'}
          accessibilityLabel={state.busy ? 'Creando rol…' : 'Crear rol'}
          primary
          disabled={disabled}
          onPress={() => void state.submit()}
        />
      )}
    </View>
  );
}

function RoleAcknowledgement({
  state,
  disabled,
}: {
  state: CreationState;
  disabled: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel="Reconozco que puedo crear un rol duplicado"
      accessibilityState={{ checked: state.acknowledged, disabled }}
      disabled={disabled}
      onPress={() => state.setAcknowledged(!state.acknowledged)}
      style={styles.acknowledgement}>
      <View style={[styles.checkbox, state.acknowledged && styles.checkboxChecked]}>
        {state.acknowledged && (
          <Text style={styles.checkboxMark} accessible={false}>
            ✓
          </Text>
        )}
      </View>
      <Text style={styles.text}>Reconozco que puedo crear un rol duplicado</Text>
    </Pressable>
  );
}

function RoleFeedback({
  message,
  status = false,
}: {
  message: string;
  status?: boolean;
}) {
  return (
    <Text
      accessibilityRole={status ? undefined : 'alert'}
      accessibilityLiveRegion={status ? 'polite' : 'assertive'}
      style={status ? styles.status : styles.error}>
      {message}
    </Text>
  );
}
