import { useCallback, useEffect, useState } from 'react';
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
  useAuthSession,
  useCreateRole,
  useDeleteRole,
  useNamedRoleMembers,
  useRoleDeletionPresentation,
  useRoleCatalog,
  type RoleError,
  type ProfileNamesReader,
  type RoleMembersAdapter,
  type RolesAdapter,
  type ServerRole,
} from '@discordia/shared';
import { mobileRolesAdapter } from '../../core/mobileRolesAdapter';
import { ServerButton } from './ServerControls';
import { rolesPanelStyles as styles } from './rolesPanel.styles';

type Props = Readonly<{
  serverId: string;
  adapter?: RolesAdapter & RoleMembersAdapter;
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
type DeletionState = ReturnType<typeof useDeleteRole>;
type RoleSelection = Readonly<{ roleId: string; name: string }>;
type ScopedSelection = Readonly<{
  scope: string;
  selection: RoleSelection | null;
}>;

const adapterIds = new WeakMap<RolesAdapter, number>();
let nextAdapterId = 0;

function adapterIdentity(adapter: RolesAdapter): number {
  const existing = adapterIds.get(adapter);
  if (existing !== undefined) return existing;
  const next = nextAdapterId + 1;
  nextAdapterId = next;
  adapterIds.set(adapter, next);
  return next;
}

type RolesWorkspaceModalProps = {
  catalog: CatalogState;
  creation: CreationState;
  deletion: DeletionState;
  roles: readonly ServerRole[];
  accessError?: RoleError;
  intent?: ServerRole;
  confirmation: string;
  deletionStatus?: string;
  freshCatalogRequired: boolean;
  deleteActionsDisabled: boolean;
  deletionBusy: boolean;
  selectedRoleId: string | null;
  selectedRoleName?: string;
  members: ReturnType<typeof useNamedRoleMembers>;
  onClose: () => void;
  onSelectRole: (role: ServerRole) => void;
  onBeginDeletion: (role: ServerRole) => void;
  onConfirmationChange: (value: string) => void;
  onCancelDeletion: () => void;
  onConfirmDeletion: () => void;
};

export function RolesPanel({
  serverId,
  adapter = mobileRolesAdapter,
  namesReader = mobileRoleMemberNamesReader,
}: Props) {
  const { session } = useAuthSession();
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  const show = () => {
    setOpened(true);
    setOpen(true);
  };
  const workspaceKey = [
    serverId,
    adapterIdentity(adapter),
    session?.identity.userId ?? '',
    session?.identity.sessionId ?? '',
  ].join('\u0000');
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
 * Keep the hook owner mounted after closing the Modal so uncertainty and
 * acknowledged deletions survive close/reopen. Filter confirmed UUIDs from
 * both paged catalog data and the create snapshot because either can be stale
 * and role names are not unique. A server, adapter, or logical-login change
 * starts a new keyed presentation scope and retires older hook work.
 */
function RolesWorkspace({
  serverId,
  adapter,
  namesReader = mobileRoleMemberNamesReader,
  open,
  onClose,
}: WorkspaceProps) {
  const catalog = useRoleCatalog(serverId, adapter);
  const created = useCreateRole(serverId, adapter, () => catalog.refresh());
  const presentation = useRoleDeletionPresentation(serverId, adapter, catalog, created);
  const selection = useRoleSelection(serverId, open);
  const selectedRoleId =
    presentation.accessError || presentation.intent || presentation.deletion.busy
      ? null
      : selection.roleId;
  const members = useNamedRoleMembers(serverId, selectedRoleId, adapter, namesReader);
  const selectedRoleName = selection.selected
    ? (presentation.roles.find(role => role.id === selection.selected?.roleId)?.name ??
      selection.selected.name)
    : undefined;
  useEffect(() => {
    if (presentation.deletion.deleted?.id === selection.selected?.roleId) {
      selection.clear();
    }
  }, [presentation.deletion.deleted?.id, selection.clear, selection.selected?.roleId]);
  const {
    deletion,
    roles,
    accessError,
    intent: currentIntent,
    confirmation: currentConfirmation,
    deletionStatus,
    freshCatalogRequired,
    creation,
  } = presentation;
  const closeWorkspace = () => {
    presentation.cancel();
    selection.clear();
    onClose();
  };
  const beginDeletion = presentation.select;
  const cancelDeletion = presentation.cancel;
  const confirmDeletion = presentation.confirm;
  if (!open) return null;
  return (
    <RolesWorkspaceModal
      catalog={catalog}
      creation={creation}
      deletion={deletion}
      roles={roles}
      accessError={accessError}
      intent={currentIntent}
      confirmation={currentConfirmation}
      deletionStatus={deletionStatus}
      freshCatalogRequired={freshCatalogRequired}
      deleteActionsDisabled={creation.busy || deletion.busy || freshCatalogRequired}
      deletionBusy={deletion.busy}
      selectedRoleId={selectedRoleId}
      selectedRoleName={selectedRoleName}
      members={members}
      onClose={closeWorkspace}
      onSelectRole={selection.select}
      onBeginDeletion={beginDeletion}
      onConfirmationChange={presentation.edit}
      onCancelDeletion={cancelDeletion}
      onConfirmDeletion={confirmDeletion}
    />
  );
}

function RolesWorkspaceModal(props: RolesWorkspaceModalProps) {
  const { creation, deletion, intent, onCancelDeletion, onClose } = props;
  return (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (creation.busy || deletion.busy) return;
        if (intent) onCancelDeletion();
        else onClose();
      }}>
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <View style={styles.dialog}>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.scrollContent}>
            <RolesDialogHeader busy={creation.busy || deletion.busy} onClose={onClose} />
            <RolesWorkspaceContent {...props} />
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function RoleDeletionFeedback({
  intent,
  deletion,
  deletionStatus,
}: Pick<RolesWorkspaceModalProps, 'intent' | 'deletion' | 'deletionStatus'>) {
  return (
    <>
      {!intent && deletionStatus && <RoleFeedback message={deletionStatus} status />}
      {!intent && deletion.uncertain && (
        <RoleFeedback
          message="La eliminación anterior pudo haberse completado. Actualizá los roles y revisá el resultado antes de volver a intentarlo."
          status
        />
      )}
      {!intent && deletion.error && <RoleFeedback message={deletion.error.message} />}
      {!intent && deletion.refreshError && (
        <RoleFeedback message={deletion.refreshError.message} />
      )}
    </>
  );
}

function RolesWorkspaceContent(props: RolesWorkspaceModalProps) {
  return (
    <>
      {!props.accessError && (
        <RoleDeletionFeedback
          intent={props.intent}
          deletion={props.deletion}
          deletionStatus={props.deletionStatus}
        />
      )}
      <RolesWorkspaceControls {...props} />
    </>
  );
}

function RolesWorkspaceControls(props: RolesWorkspaceModalProps) {
  const {
    accessError,
    intent,
    deletion,
    confirmation,
    freshCatalogRequired,
    onConfirmationChange,
    onCancelDeletion,
    onConfirmDeletion,
  } = props;
  if (accessError) return <RoleFeedback message={accessError.message} />;
  if (intent)
    return (
      <RoleConfirmation
        role={intent}
        state={deletion}
        value={confirmation}
        disabled={freshCatalogRequired}
        onChange={onConfirmationChange}
        onCancel={onCancelDeletion}
        onConfirm={onConfirmDeletion}
      />
    );
  return <RolesCatalogContent {...props} />;
}

function RolesCatalogContent({
  catalog,
  creation,
  roles,
  deleteActionsDisabled,
  deletionBusy,
  freshCatalogRequired,
  selectedRoleId,
  selectedRoleName,
  members,
  onBeginDeletion,
  onSelectRole,
}: RolesWorkspaceModalProps) {
  return (
    <>
      <RoleCatalog
        state={catalog}
        roles={roles}
        deleteActionsDisabled={deleteActionsDisabled}
        deletionBusy={deletionBusy}
        freshCatalogRequired={freshCatalogRequired}
        onDelete={onBeginDeletion}
        selectedRoleId={selectedRoleId}
        onSelectRole={onSelectRole}
      />
      {selectedRoleId && selectedRoleName && (
        <RoleMembers
          state={members}
          roleName={selectedRoleName}
          disabled={deletionBusy}
        />
      )}
      <RoleCreation state={creation} disabled={deletionBusy} />
    </>
  );
}

type RolesDialogHeaderProps = { busy: boolean; onClose: () => void };

function RolesDialogHeader({ busy, onClose }: RolesDialogHeaderProps) {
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

type RoleCatalogProps = {
  state: CatalogState;
  roles: readonly ServerRole[];
  deleteActionsDisabled: boolean;
  deletionBusy: boolean;
  freshCatalogRequired: boolean;
  selectedRoleId: string | null;
  onSelectRole: (role: ServerRole) => void;
  onDelete: (role: ServerRole) => void;
};

function RoleCatalogFeedback({
  state,
  roles,
  freshCatalogRequired,
}: Pick<RoleCatalogProps, 'state' | 'roles' | 'freshCatalogRequired'>) {
  const partial = state.loaded && !state.complete;
  return (
    <>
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
      {freshCatalogRequired && (
        <RoleFeedback
          message="Actualizá y revisá el catálogo antes de volver a intentar esta eliminación."
          status
        />
      )}
      {roles.some(role => role.isDefault) && (
        <Text style={styles.hint}>
          Seleccioná otro rol por defecto antes de eliminar el rol actual.
        </Text>
      )}
    </>
  );
}

function RoleCatalog({
  state,
  roles,
  deleteActionsDisabled,
  deletionBusy,
  freshCatalogRequired,
  selectedRoleId,
  onSelectRole,
  onDelete,
}: RoleCatalogProps) {
  const complete = state.loaded && state.complete;
  return (
    <View
      accessibilityLabel="Catálogo de roles"
      style={styles.section}
      accessibilityState={{ busy: state.loading || state.loadingMore }}>
      <Text accessibilityRole="header" style={styles.subtitle}>
        Catálogo de roles
      </Text>
      <RoleCatalogFeedback
        state={state}
        roles={roles}
        freshCatalogRequired={freshCatalogRequired}
      />
      <RoleRows
        roles={roles}
        complete={complete}
        deleteActionsDisabled={deleteActionsDisabled}
        deletionBusy={deletionBusy}
        selectedRoleId={selectedRoleId}
        onSelectRole={onSelectRole}
        onDelete={onDelete}
      />
      <RoleCatalogActions
        state={state}
        deletionBusy={deletionBusy}
        freshCatalogRequired={freshCatalogRequired}
      />
    </View>
  );
}

type RoleRowsProps = {
  roles: readonly ServerRole[];
  complete: boolean;
  deleteActionsDisabled: boolean;
  deletionBusy: boolean;
  selectedRoleId: string | null;
  onSelectRole: (role: ServerRole) => void;
  onDelete: (role: ServerRole) => void;
};

function RoleRows({
  roles,
  complete,
  deleteActionsDisabled,
  deletionBusy,
  selectedRoleId,
  onSelectRole,
  onDelete,
}: RoleRowsProps) {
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
                {role.isDefault && (
                  <Text style={styles.defaultMark}>Rol por defecto</Text>
                )}
                {selected && (
                  <Text
                    accessibilityLiveRegion="polite"
                    style={styles.selectedMarker}>
                    Seleccionado
                  </Text>
                )}
              </View>
              <ServerButton
                title="Ver miembros"
                accessibilityLabel={`Ver miembros de ${role.name}`}
                selected={selected}
                disabled={deletionBusy}
                onPress={() => onSelectRole(role)}
              />
              {!role.isDefault && (
                <ServerButton
                  title="Eliminar"
                  accessibilityLabel={'Eliminar rol ' + role.name.replace(/\s+/g, ' ')}
                  disabled={deleteActionsDisabled}
                  destructive
                  onPress={() => onDelete(role)}
                />
              )}
            </View>
          );
        })}
      </View>
    );
  }
  return complete ? <Text style={styles.empty}>Todavía no hay roles.</Text> : null;
}

function useRoleSelection(serverId: string, open: boolean) {
  const { session } = useAuthSession();
  const scope = `${serverId}\u0000${session?.identity.userId ?? ''}\u0000${session?.identity.sessionId ?? ''}`;
  const [selectionState, setSelectionState] = useState<ScopedSelection>(() => ({
    scope,
    selection: null,
  }));
  if (selectionState.scope !== scope) setSelectionState({ scope, selection: null });
  const selected = selectionState.selection;
  const select = useCallback(
    (role: ServerRole) =>
      setSelectionState({ scope, selection: { roleId: role.id, name: role.name } }),
    [scope],
  );
  const clear = useCallback(
    () => setSelectionState({ scope, selection: null }),
    [scope],
  );
  return {
    selected,
    roleId: open ? (selected?.roleId ?? null) : null,
    select,
    clear,
  };
}

function RoleMembers({
  state,
  roleName,
  disabled,
}: {
  state: ReturnType<typeof useNamedRoleMembers>;
  roleName: string;
  disabled: boolean;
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
      {state.members.length > 0 && (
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
      )}
      <View style={styles.actions}>
        <ServerButton
          title="Actualizar miembros"
          disabled={disabled || state.loading || state.loadingMore}
          onPress={() => state.refresh()}
        />
        {state.hasMore && (
          <ServerButton
            title={state.loadingMore ? 'Cargando más miembros…' : 'Cargar más miembros'}
            disabled={disabled || state.loading || state.loadingMore}
            onPress={() => state.loadMore()}
          />
        )}
        {state.loaded && state.members.length > 0 && (
          <ServerButton
            title="Reintentar nombres"
            disabled={disabled || state.namesLoading}
            onPress={() => void state.retryNames()}
          />
        )}
      </View>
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

type RoleCatalogActionsProps = {
  state: CatalogState;
  deletionBusy: boolean;
  freshCatalogRequired: boolean;
};

function RoleCatalogActions({
  state,
  deletionBusy,
  freshCatalogRequired,
}: RoleCatalogActionsProps) {
  return (
    <View style={styles.actions}>
      <ServerButton
        title="Actualizar roles"
        disabled={state.loading || state.loadingMore || deletionBusy}
        onPress={() => state.refresh()}
      />
      {state.hasMore && (
        <ServerButton
          title={state.loadingMore ? 'Cargando más roles…' : 'Cargar más roles'}
          disabled={
            state.loading || state.loadingMore || deletionBusy || freshCatalogRequired
          }
          onPress={() => state.loadMore()}
        />
      )}
    </View>
  );
}

type RoleCreationProps = { state: CreationState; disabled: boolean };

function RoleCreation({ state, disabled }: RoleCreationProps) {
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.subtitle}>
        Crear un rol
      </Text>
      <Text style={styles.hint}>
        El servidor decide qué permisos hacen falta para crear roles y confirma cada
        intento.
      </Text>
      {state.created && <RoleCreated state={state} disabled={disabled} />}
      <RoleCreateForm state={state} deletionBusy={disabled} />
    </View>
  );
}

type RoleCreatedProps = { state: CreationState; disabled: boolean };

function RoleCreated({ state, disabled }: RoleCreatedProps) {
  return (
    <View style={styles.created}>
      <RoleFeedback message={`Rol ${state.created?.name} creado.`} status />
      {state.refreshError && <RoleFeedback message={state.refreshError.message} />}
      <ServerButton
        title="Crear otro rol"
        disabled={disabled}
        onPress={() => state.reset()}
      />
    </View>
  );
}

type RoleCreateFormProps = {
  state: CreationState;
  deletionBusy: boolean;
};

function RoleCreateForm({ state, deletionBusy }: RoleCreateFormProps) {
  const disabled = deletionBusy || state.busy || (state.uncertain && !state.acknowledged);
  return (
    <View style={styles.created}>
      <TextInput
        accessibilityLabel="Nombre del rol"
        autoCapitalize="none"
        autoCorrect={false}
        editable={!state.created && !state.busy && !deletionBusy}
        returnKeyType="done"
        style={styles.input}
        value={state.name}
        accessibilityHint={state.nameError}
        onChangeText={state.setName}
        onSubmitEditing={() => void state.submit()}
      />
      {state.nameError && <RoleFeedback message={state.nameError} />}
      {state.uncertain && <RoleAcknowledgement state={state} disabled={deletionBusy} />}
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

type RoleAcknowledgementProps = {
  state: CreationState;
  disabled: boolean;
};

function RoleAcknowledgement({ state, disabled }: RoleAcknowledgementProps) {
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

type RoleConfirmationProps = {
  role: ServerRole;
  state: DeletionState;
  value: string;
  disabled: boolean;
  success?: string;
  onChange: (value: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
};

function RoleDeletionConsentFeedback({
  state,
  success,
}: {
  state: DeletionState;
  success?: string;
}) {
  return (
    <>
      {state.uncertain && (
        <>
          <RoleFeedback
            message="La eliminación anterior pudo haberse completado. Revisá el catálogo antes de volver a intentarlo."
            status
          />
          <RoleDeletionAcknowledgement state={state} />
        </>
      )}
      {success && <RoleFeedback message={success} status />}
      {state.error && <RoleFeedback message={state.error.message} />}
      {state.refreshError && <RoleFeedback message={state.refreshError.message} />}
    </>
  );
}

function RoleConfirmationActions({
  state,
  canConfirm,
  onCancel,
  onConfirm,
}: Pick<RoleConfirmationProps, 'state' | 'onCancel' | 'onConfirm'> & {
  canConfirm: boolean;
}) {
  return (
    <View style={styles.confirmationActions}>
      <ServerButton
        title="Cancelar eliminación"
        accessibilityLabel="Cancelar eliminación"
        disabled={state.busy}
        onPress={onCancel}
      />
      <ServerButton
        title={state.busy ? 'Eliminando rol…' : 'Confirmar eliminación'}
        accessibilityLabel="Confirmar eliminación"
        primary
        destructive
        disabled={!canConfirm}
        onPress={onConfirm}
      />
    </View>
  );
}

function RoleConfirmation({
  role,
  state,
  value,
  disabled,
  success,
  onChange,
  onCancel,
  onConfirm,
}: RoleConfirmationProps) {
  const canConfirm =
    !disabled &&
    !state.busy &&
    value === role.name &&
    (!state.uncertain || state.acknowledged);
  return (
    <View style={styles.confirmation}>
      <Text accessibilityRole="header" style={styles.subtitle}>
        Eliminar rol
      </Text>
      <Text style={styles.roleName}>{role.name}</Text>
      <Text style={styles.hint}>
        Se eliminarán sus asignaciones y permisos asociados.
      </Text>
      <RoleDeletionConsentFeedback state={state} success={success} />
      <Text style={styles.hint}>Nombre del rol a eliminar</Text>
      <TextInput
        accessibilityLabel="Nombre del rol a eliminar"
        accessibilityHint="Escribí el nombre exacto del rol, respetando mayúsculas y espacios."
        autoCapitalize="none"
        autoCorrect={false}
        editable={!state.busy && !disabled}
        returnKeyType="done"
        style={styles.input}
        value={value}
        onChangeText={onChange}
      />
      <RoleConfirmationActions
        state={state}
        canConfirm={canConfirm}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />
    </View>
  );
}

type RoleDeletionAcknowledgementProps = { state: DeletionState };

function RoleDeletionAcknowledgement({ state }: RoleDeletionAcknowledgementProps) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel="Reconozco que la eliminación anterior pudo haberse completado"
      accessibilityState={{ checked: state.acknowledged, disabled: state.busy }}
      disabled={state.busy}
      onPress={() => state.setAcknowledged(!state.acknowledged)}
      style={styles.acknowledgement}>
      <View style={[styles.checkbox, state.acknowledged && styles.checkboxChecked]}>
        {state.acknowledged && (
          <Text style={styles.checkboxMark} accessible={false}>
            ✓
          </Text>
        )}
      </View>
      <Text style={styles.text}>
        Reconozco que la eliminación anterior pudo haberse completado
      </Text>
    </Pressable>
  );
}

type RoleFeedbackProps = {
  message: string;
  status?: boolean;
};

function RoleFeedback({ message, status = false }: RoleFeedbackProps) {
  return (
    <Text
      accessibilityRole={status ? undefined : 'alert'}
      accessibilityLiveRegion={status ? 'polite' : 'assertive'}
      style={status ? styles.status : styles.error}>
      {message}
    </Text>
  );
}
