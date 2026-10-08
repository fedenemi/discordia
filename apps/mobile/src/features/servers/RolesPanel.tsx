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
  useRoleCatalog,
  type RoleError,
  type RolesAdapter,
  type ServerRole,
} from '@discordia/shared';
import { mobileRolesAdapter } from '../../core/mobileRolesAdapter';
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

export function RolesPanel({ serverId, adapter = mobileRolesAdapter }: Props) {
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
  const catalogLost = isCatalogAccessLoss(catalog.error);
  const createLost =
    creation.error?.code === 'session_expired' || creation.error?.code === 'unavailable';
  const accessError = catalogLost
    ? catalog.error
    : createLost
      ? creation.error
      : undefined;
  const roles = accessError ? [] : mergeRoleCatalog(catalog.roles, creation.created);
  if (!open) return null;
  return (
    <RolesWorkspaceModal
      catalog={catalog}
      creation={creation}
      roles={roles}
      accessError={accessError}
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

function RolesWorkspaceModal({
  catalog,
  creation,
  roles,
  accessError,
  onClose,
}: {
  catalog: CatalogState;
  creation: CreationState;
  roles: readonly ServerRole[];
  accessError?: RoleError;
  onClose: () => void;
}) {
  return (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (!creation.busy) onClose();
      }}>
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <View style={styles.dialog}>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.scrollContent}>
            <RolesDialogHeader busy={creation.busy} onClose={onClose} />
            {accessError ? (
              <RoleFeedback message={accessError.message} />
            ) : (
              <>
                <RoleCatalog state={catalog} roles={roles} />
                <RoleCreation state={creation} />
              </>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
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
}: {
  state: CatalogState;
  roles: readonly ServerRole[];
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
      <RoleRows roles={roles} complete={complete} />
      <RoleCatalogActions state={state} />
    </View>
  );
}

function RoleRows({
  roles,
  complete,
}: {
  roles: readonly ServerRole[];
  complete: boolean;
}) {
  if (roles.length) {
    return (
      <View style={styles.roleList}>
        {roles.map(role => (
          <Text key={role.id} style={styles.roleRow}>
            {role.name}
          </Text>
        ))}
      </View>
    );
  }
  return complete ? <Text style={styles.empty}>Todavía no hay roles.</Text> : null;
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
