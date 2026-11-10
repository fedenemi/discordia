import { ActivityTextInput as TextInput } from '../../components/ui/ActivityTextInput';
import {
  useActionToastResult,
  useAuthSession,
  useCreateRole,
  useDefaultRole,
  useDeleteRole,
  useNamedRoleMembers,
  useRoleDeletionPresentation,
  useRolePermissionEditor,
  useRoleCatalog,
  useRoleOrderAuthority,
  useRoleOrdering,
  type MembershipAdapter,
  type MemberRolesAdapter,
  type ProfileNamesReader,
  type RoleMembersAdapter,
  type RolesAdapter,
  type ServerRole,
} from '@discordia/shared';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Text, View } from 'react-native';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';

import {
  mobileRoleMemberNamesReader,
  mobileRolesAdapter,
} from '../../core/mobileRolesAdapter';
import { ServerButton } from './ServerControls';
import { PermissionEditorPanel } from './RolePermissionCatalog';
import { RoleMembers } from './RoleMembers';
import { RoleMemberPicker, useRoleMemberPicker } from './MemberRolesPanel';
import { admin, AdminIconButton } from './AdministrationUI';
import { rolesPanelStyles as styles } from './rolesPanel.styles';
import { RoleOrderControls, RoleOrderFeedback } from './RoleOrderControls';

type Props = {
  serverId: string;
  adapter?: RolesAdapter & RoleMembersAdapter;
  assignmentsAdapter?: RolesAdapter & MemberRolesAdapter;
  membershipAdapter?: MembershipAdapter;
  namesReader?: ProfileNamesReader;
};
type CreationState = ReturnType<typeof useCreateRole>;
type DeletionState = ReturnType<typeof useDeleteRole>;
type CatalogState = ReturnType<typeof useRoleCatalog>;
/** The workspace survives tab changes, and a new logical login retires all reads.
 * Permission, default-role, deletion and assignment commands keep Shared's locks.
 */
export function RolesPanel({
  serverId,
  adapter = mobileRolesAdapter,
  assignmentsAdapter = mobileRolesAdapter,
  membershipAdapter,
  namesReader = mobileRoleMemberNamesReader,
}: Props) {
  const { session } = useAuthSession();
  const scope = `${serverId}:${session?.identity.userId}:${session?.identity.sessionId}`;
  const [owner, setOwner] = useState(() => ({
    scope,
    adapter,
    assignmentsAdapter,
    membershipAdapter,
    namesReader,
    version: 0,
  }));
  if (
    owner.scope !== scope ||
    owner.adapter !== adapter ||
    owner.assignmentsAdapter !== assignmentsAdapter ||
    owner.membershipAdapter !== membershipAdapter ||
    owner.namesReader !== namesReader
  )
    setOwner({
      scope,
      adapter,
      assignmentsAdapter,
      membershipAdapter,
      namesReader,
      version: owner.version + 1,
    });
  return (
    <RolesWorkspace
      key={owner.version}
      serverId={serverId}
      adapter={adapter}
      assignmentsAdapter={assignmentsAdapter}
      membershipAdapter={membershipAdapter}
      namesReader={namesReader}
    />
  );
}

function defaultRoleCatalog(state: ReturnType<typeof useDefaultRole>): CatalogState {
  const error = state.catalogError ?? state.refreshError;
  return {
    roles: state.roles,
    accessVersion: state.accessVersion,
    loaded: state.loaded,
    complete:
      state.loaded &&
      state.nextCursor === null &&
      !error &&
      !state.loading &&
      !state.loadingMore,
    loading: state.loading,
    loadingMore: state.loadingMore,
    nextCursor: state.nextCursor,
    error,
    hasMore: state.hasMore,
    refresh: state.refresh,
    loadMore: state.loadMore,
  };
}

function useRolesWorkspace(
  serverId: string,
  adapter: RolesAdapter,
  assignmentLocked: boolean,
  assignmentsAdapter: MemberRolesAdapter,
  membershipAdapter?: MembershipAdapter,
) {
  const defaultRole = useDefaultRole(serverId, adapter);
  const catalog = defaultRoleCatalog(defaultRole);
  const authority = useRoleOrderAuthority({
    serverId,
    roles: catalog.roles,
    catalogComplete: catalog.complete,
    catalogAccessVersion: catalog.accessVersion,
    membership: membershipAdapter,
    assignments: assignmentsAdapter,
  });
  const ordering = useRoleOrdering({
    serverId,
    adapter,
    roles: catalog.roles,
    catalogComplete: catalog.complete,
    accessVersion: catalog.accessVersion,
    authority: authority.authority,
    refreshCatalog: catalog.refresh,
    refreshAuthority: authority.refresh,
  });
  const creation = useCreateRole(serverId, adapter, () => catalog.refresh());
  useActionToastResult(creation.created, 'Rol creado correctamente.');
  useActionToastResult(defaultRole.selectedDefault, 'Rol predeterminado actualizado.');
  const presentation = useRoleDeletionPresentation(serverId, adapter, catalog, creation);
  useActionToastResult(presentation.deletion.deleted, 'Rol eliminado correctamente.');
  const editor = useRolePermissionEditor({
    adapter,
    catalog,
    roles: presentation.roles,
    creationBusy:
      creation.busy ||
      presentation.deletion.busy ||
      Boolean(presentation.intent) ||
      defaultRole.busy ||
      assignmentLocked ||
      ordering.pending,
  });
  const deletedId = presentation.deletion.deleted?.id;
  const selectedId = editor.selected?.id;
  const discard = editor.discard;
  useEffect(() => {
    if (deletedId && selectedId === deletedId) discard();
  }, [deletedId, selectedId, discard]);
  return { defaultRole, catalog, creation, presentation, editor, ordering };
}

type Workspace = ReturnType<typeof useRolesWorkspace>;
type WorkspaceProps = {
  serverId: string;
  adapter: RolesAdapter & RoleMembersAdapter;
  assignmentsAdapter: RolesAdapter & MemberRolesAdapter;
  membershipAdapter?: MembershipAdapter;
  namesReader: ProfileNamesReader;
};
function RolesWorkspace({
  serverId,
  adapter,
  assignmentsAdapter,
  membershipAdapter,
  namesReader,
}: WorkspaceProps) {
  const picker = useRoleMemberPicker(serverId, assignmentsAdapter, namesReader);
  const workspace = useRolesWorkspace(
    serverId,
    adapter,
    picker.locked,
    assignmentsAdapter,
    membershipAdapter,
  );
  const { creation, presentation, editor, defaultRole, ordering } = workspace;
  usePermissionSavedToast(editor.saved);
  const members = useNamedRoleMembers(
    serverId,
    editor.selected?.id ?? null,
    adapter,
    namesReader,
  );
  const locked =
    creation.busy ||
    presentation.deletion.busy ||
    defaultRole.busy ||
    picker.locked ||
    ordering.pending;
  const error = presentation.accessError ?? editor.accessError;
  if (error) return <RoleFeedback message={error.message} />;
  return (
    <View style={admin.workspace}>
      <RoleWorkspaceFeedback workspace={workspace} />
      {presentation.roles.map(role => (
        <RoleCard key={role.id} role={role} workspace={workspace} locked={locked}>
          {editor.selected?.id === role.id && !presentation.intent && (
            <View style={admin.divider}>
              <PermissionEditorPanel editor={editor} />
              <RoleMembers state={members} roleName={role.name} disabled={locked} />
              <RoleMemberPicker
                model={picker}
                role={role}
                disabled={locked || editor.dirty || editor.busy}
                changed={members.refresh}
              />
            </View>
          )}
        </RoleCard>
      ))}
      <RoleCreation state={creation} disabled={locked || editor.dirty || editor.busy} />
      <RolePaging workspace={workspace} locked={locked} />
    </View>
  );
}

function RoleWorkspaceFeedback({ workspace }: { workspace: Workspace }) {
  const { catalog, presentation, ordering } = workspace;
  return (
    <>
      {catalog.loading && <RoleFeedback message="Cargando roles…" status />}
      {catalog.error && <RoleFeedback message={catalog.error.message} />}
      {presentation.deletion.error && !presentation.intent && (
        <RoleFeedback message={presentation.deletion.error.message} />
      )}
      {presentation.deletion.refreshError && (
        <RoleFeedback message={presentation.deletion.refreshError.message} />
      )}
      <RoleOrderFeedback ordering={ordering} />
    </>
  );
}
function RolePaging({ workspace, locked }: { workspace: Workspace; locked: boolean }) {
  const { catalog, presentation, editor } = workspace;
  return (
    <>
      {catalog.hasMore && (
        <ServerButton
          title={catalog.loadingMore ? 'Cargando…' : 'Cargar más roles'}
          disabled={locked || editor.rowActionsDisabled || catalog.loadingMore}
          onPress={editor.loadMore}
        />
      )}
      {(catalog.error ||
        presentation.freshCatalogRequired ||
        editor.currentRecovery?.status === 'required') && (
        <ServerButton
          title="Revisar roles"
          disabled={locked || editor.busy || catalog.loading}
          onPress={editor.refresh}
        />
      )}
    </>
  );
}

function usePermissionSavedToast(
  saved: ReturnType<typeof useRolePermissionEditor>['saved'],
) {
  useActionToastResult(saved, 'Permisos guardados correctamente');
}

function RoleCard({
  role,
  workspace,
  locked,
  children,
}: {
  role: ServerRole;
  workspace: Workspace;
  locked: boolean;
  children: ReactNode;
}) {
  const { editor, presentation } = workspace;
  const toggleRef = useRef<View>(null);
  const expanded = editor.selected?.id === role.id;
  const deleting = presentation.intent?.id === role.id;
  return (
    <View style={[admin.card, expanded && { borderColor: '#7773BE' }]}>
      <View style={admin.row}>
        <Pressable
          ref={toggleRef}
          accessibilityRole="button"
          accessibilityLabel={role.name}
          accessibilityState={{ expanded, disabled: locked || editor.rowActionsDisabled }}
          disabled={locked || editor.rowActionsDisabled}
          style={[admin.row, admin.grow, { minHeight: 48 }]}
          onPress={() => {
            if (expanded && !editor.dirty) editor.discard();
            else editor.select(role);
          }}>
          <View style={[admin.wrap, admin.grow]}>
            <Text style={admin.title}>{role.name}</Text>
            {role.isDefault && <Text style={admin.badge}>Rol por defecto</Text>}
          </View>
          <Text style={admin.muted}>{expanded ? '⌃' : '⌄'}</Text>
        </Pressable>
        {!role.isDefault && (
          <AdminIconButton
            icon="delete"
            label={`Eliminar rol ${role.name}`}
            disabled={locked || editor.dirty || editor.busy || catalogBusy(workspace)}
            onPress={() => presentation.select(role)}
          />
        )}
      </View>
      <RoleOrderControls
        role={role}
        ordering={workspace.ordering}
        roleFocusRef={toggleRef}
        locked={
          locked ||
          editor.dirty ||
          editor.busy ||
          catalogBusy(workspace) ||
          presentation.freshCatalogRequired
        }
      />
      {deleting && (
        <RoleConfirmation
          role={role}
          state={presentation.deletion}
          value={presentation.confirmation}
          disabled={presentation.freshCatalogRequired}
          onChange={presentation.edit}
          onCancel={presentation.cancel}
          onConfirm={presentation.confirm}
        />
      )}
      {children}
      {expanded && !deleting && (
        <DefaultRoleOption
          state={workspace.defaultRole}
          role={role}
          disabled={locked || editor.dirty || editor.busy}
        />
      )}
    </View>
  );
}
function catalogBusy(workspace: Workspace) {
  return (
    workspace.catalog.loading ||
    workspace.catalog.loadingMore ||
    workspace.presentation.freshCatalogRequired
  );
}

function DefaultRoleOption({
  state,
  role,
  disabled,
}: {
  state: ReturnType<typeof useDefaultRole>;
  role: ServerRole;
  disabled: boolean;
}) {
  if (role.isDefault) return null;
  const blocked =
    disabled ||
    state.busy ||
    state.loading ||
    state.loadingMore ||
    state.uncertain ||
    Boolean(state.catalogError || state.refreshError) ||
    !state.roles.some(candidate => candidate.id === role.id);
  return (
    <View style={admin.divider}>
      <ServerButton
        title="Establecer como predeterminado"
        disabled={blocked}
        onPress={() => {
          if (!blocked) {
            state.setSelectedRoleId(role.id);
            void state.submit();
          }
        }}
      />
      {state.selectedRoleId === role.id && (
        <>
          {state.error && <RoleFeedback message={state.error.message} />}
          {state.selectionError && <RoleFeedback message={state.selectionError} />}
          {state.uncertain && (
            <RoleFeedback
              message="El cambio pudo haberse guardado. Revisá los roles antes de continuar."
              status
            />
          )}
        </>
      )}
    </View>
  );
}

function RoleCreation({ state, disabled }: { state: CreationState; disabled: boolean }) {
  const [creating, setCreating] = useState(false);
  if (state.created && creating) setCreating(false);
  const blocked = disabled || state.busy || (state.uncertain && !state.acknowledged);
  return (
    <View style={admin.workspace}>
      {creating || state.uncertain ? (
        <TextInput
          accessibilityLabel="Nombre del rol"
          placeholder="Nombre del rol"
          autoFocus
          placeholderTextColor="#A6A6B8"
          value={state.name}
          onChangeText={state.setName}
          editable={!blocked}
          autoCorrect={false}
          style={admin.input}
          returnKeyType="done"
          submitBehavior="submit"
          onSubmitEditing={() => {
            if (!blocked && !state.created) void state.submit();
          }}
          onBlur={() => {
            if (!state.busy && !state.uncertain) {
              setCreating(false);
              state.reset();
            }
          }}
        />
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Crear rol"
          disabled={disabled}
          style={[admin.dashed, disabled && admin.disabled]}
          onPress={() => {
            state.reset();
            setCreating(true);
          }}>
          <Text style={admin.plus}>+</Text>
        </Pressable>
      )}
      {state.nameError && <RoleFeedback message={state.nameError} />}
      {state.uncertain && <RoleAcknowledgement state={state} disabled={disabled} />}
      {state.error && <RoleFeedback message={state.error.message} />}
      {state.refreshError && <RoleFeedback message={state.refreshError.message} />}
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
