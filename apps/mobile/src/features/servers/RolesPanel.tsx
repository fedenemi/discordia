import { useState } from 'react';
import {
  ActivityIndicator,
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
  useCreateRole,
  useAuthSession,
  useNamedRoleMembers,
  useRoleCatalog,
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
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  const show = () => {
    setOpened(true);
    setOpen(true);
  };
  return (
    <View style={styles.entry}>
      <ServerButton title="Roles" accessibilityLabel="Roles" onPress={show} />
      {opened && (
        <RolesWorkspace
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
  const { catalog, creation, accessError, members, roles } = useRoleWorkspaceData(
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
  const catalogLost = isCatalogAccessLoss(catalog.error);
  const createLost =
    creation.error?.code === 'session_expired' || creation.error?.code === 'unavailable';
  const accessError = catalogLost
    ? catalog.error
    : createLost
      ? creation.error
      : undefined;
  // Terminal access loss retires member work and hides its observations too.
  const members = useNamedRoleMembers(
    serverId,
    accessError ? null : roleId,
    adapter,
    namesReader,
  );
  const roles = accessError ? [] : mergeRoleCatalog(catalog.roles, creation.created);
  return { catalog, creation, accessError, members, roles };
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
  onClose: () => void;
};

function RolesWorkspaceModal(props: RolesWorkspaceModalProps) {
  return (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (!props.creation.busy) props.onClose();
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
  onClose,
}: RolesWorkspaceModalProps) {
  return (
    <>
      <RolesDialogHeader busy={creation.busy} onClose={onClose} />
      {accessError ? (
        <RoleFeedback message={accessError.message} />
      ) : (
        <>
          <RoleCatalog
            state={catalog}
            roles={roles}
            selectedRoleId={selectedRoleId}
            onSelectRole={onSelectRole}
          />
          {selectedRoleId && selectedRoleName && (
            <RoleMembers state={members} roleName={selectedRoleName} />
          )}
          <RoleCreation state={creation} />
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
    <View
      accessibilityLabel="Catálogo de roles"
      style={styles.section}
      accessibilityState={{ busy: state.loading || state.loadingMore }}>
      <Text accessibilityRole="header" style={styles.subtitle}>
        Catálogo de roles
      </Text>
      {state.loading && (
        <View style={styles.loading}>
          <ActivityIndicator color="#AAA8FF" />
          <RoleFeedback message="Cargando roles…" status />
        </View>
      )}
      {state.loaded && (
        <RoleFeedback
          message={partial ? 'Catálogo parcial.' : 'Catálogo completo.'}
          status
        />
      )}
      {state.error && <RoleFeedback message={state.error.message} />}
      <RoleRows
        roles={roles}
        complete={complete}
        selectedRoleId={selectedRoleId}
        onSelectRole={onSelectRole}
      />
      <RoleCatalogActions state={state} />
    </View>
  );
}

function RoleRows({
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
  if (roles.length) {
    return (
      <View style={styles.roleList}>
        {roles.map(role => {
          const selected = selectedRoleId === role.id;
          return (
            <View
              key={role.id}
              style={[styles.roleRow, selected && styles.selectedRoleRow]}>
              <View style={styles.roleLabel}>
                <Text style={styles.roleName}>{role.name}</Text>
                {selected && (
                  <Text accessibilityLiveRegion="polite" style={styles.selectedMarker}>
                    Seleccionado
                  </Text>
                )}
              </View>
              <ServerButton
                title="Ver miembros"
                accessibilityLabel={`Ver miembros de ${role.name}`}
                selected={selected}
                onPress={() => onSelectRole(role)}
              />
            </View>
          );
        })}
      </View>
    );
  }
  return complete ? <Text style={styles.empty}>Todavía no hay roles.</Text> : null;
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

function RoleCatalogActions({ state }: { state: CatalogState }) {
  return (
    <View style={styles.actions}>
      <ServerButton
        title="Actualizar roles"
        disabled={state.loading || state.loadingMore}
        onPress={() => state.refresh()}
      />
      {state.hasMore && (
        <ServerButton
          title={state.loadingMore ? 'Cargando más roles…' : 'Cargar más roles'}
          disabled={state.loading || state.loadingMore}
          onPress={() => state.loadMore()}
        />
      )}
    </View>
  );
}

function RoleCreation({ state }: { state: CreationState }) {
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.subtitle}>
        Crear un rol
      </Text>
      <Text style={styles.hint}>
        El servidor decide qué permisos hacen falta para crear roles y confirma cada
        intento.
      </Text>
      {state.created && <RoleCreated state={state} />}
      <RoleCreateForm state={state} />
    </View>
  );
}

function RoleCreated({ state }: { state: CreationState }) {
  return (
    <View style={styles.created}>
      <RoleFeedback message={`Rol ${state.created?.name} creado.`} status />
      {state.refreshError && <RoleFeedback message={state.refreshError.message} />}
      <ServerButton title="Crear otro rol" onPress={() => state.reset()} />
    </View>
  );
}

function RoleCreateForm({ state }: { state: CreationState }) {
  const disabled = state.busy || (state.uncertain && !state.acknowledged);
  return (
    <View style={styles.created}>
      <TextInput
        accessibilityLabel="Nombre del rol"
        autoCapitalize="none"
        autoCorrect={false}
        editable={!state.created && !state.busy}
        returnKeyType="done"
        style={styles.input}
        value={state.name}
        accessibilityHint={state.nameError}
        onChangeText={state.setName}
        onSubmitEditing={() => void state.submit()}
      />
      {state.nameError && <RoleFeedback message={state.nameError} />}
      {state.uncertain && <RoleAcknowledgement state={state} />}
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

function RoleAcknowledgement({ state }: { state: CreationState }) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel="Reconozco que puedo crear un rol duplicado"
      accessibilityState={{ checked: state.acknowledged }}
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
