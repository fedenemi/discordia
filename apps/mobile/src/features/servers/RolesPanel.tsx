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
  useRoleCatalog,
  useRolePermissionEditor,
  type RoleError,
  type RolesAdapter,
  type ServerRole,
} from '@discordia/shared';
import { mobileRolesAdapter } from '../../core/mobileRolesAdapter';
import { RolePermissionCatalog } from './RolePermissionCatalog';
import { ServerButton } from './ServerControls';
import { rolesPanelStyles as styles } from './rolesPanel.styles';

type Props = Readonly<{ serverId: string; adapter?: RolesAdapter }>;
type WorkspaceProps = Readonly<{
  serverId: string;
  adapter: RolesAdapter;
  open: boolean;
  onClose: () => void;
}>;
type CatalogState = ReturnType<typeof useRoleCatalog>;
type CreationState = ReturnType<typeof useCreateRole>;
type PermissionEditor = ReturnType<typeof useRolePermissionEditor>;
type RolesWorkspaceModalProps = Readonly<{
  open: boolean;
  catalog: CatalogState;
  creation: CreationState;
  roles: readonly ServerRole[];
  accessError?: RoleError;
  editor: PermissionEditor;
  onClose: () => void;
}>;

export function RolesPanel({ serverId, adapter = mobileRolesAdapter }: Props) {
  const { session } = useAuthSession();
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  const [adapterIdentity, setAdapterIdentity] = useState({ adapter, version: 0 });
  if (adapterIdentity.adapter !== adapter) {
    setAdapterIdentity({
      adapter,
      version: adapterIdentity.version + 1,
    });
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
function RolesWorkspace({ serverId, adapter, open, onClose }: WorkspaceProps) {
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
  const editingLost = editor.accessError;
  const accessError = catalogLost
    ? catalog.error
    : createLost
      ? creation.error
      : editingLost
        ? editingLost
        : undefined;
  const roles = accessError ? [] : availableRoles;
  return (
    <RolesWorkspaceModal
      open={open}
      catalog={catalog}
      creation={creation}
      roles={roles}
      accessError={accessError}
      editor={editor}
      onClose={onClose}
    />
  );
}

function isCatalogAccessLoss(error?: RoleError): boolean {
  return (
    error?.code === 'session_expired' ||
    error?.code === 'forbidden' ||
    error?.code === 'unavailable'
  );
}

function RolesWorkspaceModal(props: RolesWorkspaceModalProps) {
  const closeDisabled = props.creation.busy || (props.editor.busy && !props.accessError);
  return (
    <Modal
      visible={props.open}
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (!closeDisabled) props.onClose();
      }}>
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <View style={styles.dialog}>
          <RolesWorkspaceContents {...props} closeDisabled={closeDisabled} />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function RolesWorkspaceContents({
  catalog,
  creation,
  roles,
  accessError,
  open,
  editor,
  onClose,
  closeDisabled,
}: RolesWorkspaceModalProps & { closeDisabled: boolean }) {
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.scrollContent}>
      <RolesDialogHeader busy={closeDisabled} onClose={onClose} />
      {accessError ? (
        <RoleFeedback message={accessError.message} />
      ) : (
        <>
          <RolePermissionCatalog
            catalog={catalog}
            roles={roles}
            editor={editor}
            visible={open}
          />
          {open && <RoleCreation state={creation} permissionBusy={editor.busy} />}
        </>
      )}
    </ScrollView>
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
