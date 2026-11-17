import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { Text, View } from 'react-native';
import { admin } from './AdministrationUI';
import {
  type RolePermission,
  type RolePermissionEditorCatalog,
  type ServerRole,
  useRolePermissionEditor,
} from '@discordia/shared';
import { ROLE_PERMISSION_VALUES } from '../../../../../packages/shared/src/roles/roles';
import { ServerButton } from './ServerControls';
import { rolesPanelStyles as styles } from './rolesPanel.styles';

type Editor = ReturnType<typeof useRolePermissionEditor>;
type Props = Readonly<{
  catalog: RolePermissionEditorCatalog;
  roles: readonly ServerRole[];
  editor: Editor;
  visible: boolean;
  selectedMemberRoleId: string | null;
  onSelectMembers: (role: ServerRole) => void;
}>;

const permissionLabels: Record<RolePermission, string> = {
  administrator: 'Administración',
  ban_members: 'Banear miembros',
  connect_voice: 'Conectar a canales de voz',
  create_invites: 'Crear invitaciones',
  manage_channels: 'Administrar canales',
  manage_emojis: 'Gestionar emojis',
  add_reactions: 'Reaccionar a mensajes',
  manage_messages: 'Administrar mensajes',
  manage_roles: 'Administrar roles',
  mention_everyone: 'Mencionar roles y a todos',
  send_messages: 'Enviar mensajes',
  speak: 'Hablar en canales de voz',
  view_channels: 'Ver canales',
};

const permissionDescriptions: Partial<Record<RolePermission, string>> = {
  manage_emojis: 'Permite subir y eliminar los emojis personalizados del servidor.',
  mention_everyone: 'Habilita menciones a roles y @everyone.',
};

export function RolePermissionCatalog({
  catalog,
  roles,
  editor,
  visible,
  selectedMemberRoleId,
  onSelectMembers,
}: Props) {
  if (!visible) return null;
  return (
    <View
      accessibilityLabel="Catálogo de roles"
      style={styles.section}
      accessibilityState={{ busy: catalog.loading || catalog.loadingMore }}>
      <Text accessibilityRole="header" style={styles.subtitle} allowFontScaling>
        Catálogo de roles
      </Text>
      <CatalogFeedback catalog={catalog} />
      <CatalogRows
        roles={roles}
        complete={catalog.loaded && catalog.complete}
        selectedId={editor.selected?.id}
        selectedMemberRoleId={selectedMemberRoleId}
        disabled={editor.rowActionsDisabled}
        onSelect={editor.select}
        onSelectMembers={onSelectMembers}
      />
      <PermissionEditorPanel editor={editor} />
      <CatalogActions state={catalog} editor={editor} />
    </View>
  );
}

function CatalogFeedback({ catalog }: { catalog: RolePermissionEditorCatalog }) {
  return (
    <>
      {catalog.loading && <RoleFeedback message="Cargando roles…" status />}
      {catalog.error && <RoleFeedback message={catalog.error.message} />}
      {catalog.loaded && (
        <RoleFeedback
          message={catalog.complete ? 'Catálogo completo.' : 'Catálogo parcial.'}
          status
        />
      )}
    </>
  );
}

function CatalogRows({
  roles,
  complete,
  selectedId,
  selectedMemberRoleId,
  disabled,
  onSelect,
  onSelectMembers,
}: {
  roles: readonly ServerRole[];
  complete: boolean;
  selectedId?: string;
  selectedMemberRoleId: string | null;
  disabled: boolean;
  onSelect: (role: ServerRole) => void;
  onSelectMembers: (role: ServerRole) => void;
}) {
  if (!roles.length)
    return complete ? <Text style={styles.empty}>Todavía no hay roles.</Text> : null;
  return (
    <View style={styles.roleList}>
      {roles.map(role => {
        const selectedForMembers = selectedMemberRoleId === role.id;
        const selectedForEditing = selectedId === role.id;
        return (
          <View
            style={[styles.roleRow, selectedForMembers && styles.selectedRoleRow]}
            key={role.id}>
            <View style={styles.roleLabel}>
              <Text style={styles.roleName} allowFontScaling>
                {role.name}
              </Text>
              {selectedForMembers && (
                <Text
                  accessibilityLabel="Seleccionado para ver miembros"
                  accessibilityLiveRegion="polite"
                  style={styles.selectedMarker}>
                  Seleccionado
                </Text>
              )}
              {selectedForEditing && (
                <Text
                  accessibilityLabel="Seleccionado para editar permisos"
                  accessibilityLiveRegion="polite"
                  style={styles.selectedMarker}>
                  Seleccionado
                </Text>
              )}
              <Text style={styles.hint} allowFontScaling>
                Posición {role.hierarchyPosition}
              </Text>
            </View>
            <View style={styles.actions}>
              <ServerButton
                title="Ver miembros"
                accessibilityLabel={`Ver miembros de ${role.name}`}
                selected={selectedForMembers}
                onPress={() => onSelectMembers(role)}
              />
              <ServerButton
                title="Editar permisos"
                accessibilityLabel={`Editar permisos de ${role.name}, posición ${role.hierarchyPosition}`}
                selected={selectedForEditing}
                disabled={disabled}
                onPress={() => onSelect(role)}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}

export function PermissionEditorPanel({ editor }: { editor: Editor }) {
  const role = editor.selected;
  if (!role) return null;
  return (
    <View accessibilityLabel={`Permisos de ${role.name}`} style={admin.workspace}>
      <Text accessibilityRole="header" style={admin.title}>
        Permisos
      </Text>
      {editor.discardRequested && editor.dirty && (
        <RoleFeedback message="Descartá los cambios antes de elegir otro rol." status />
      )}
      <PermissionChoices editor={editor} />
      <EditorFeedback editor={editor} />
      <View style={admin.wrap}>
        <ServerButton
          title="Descartar cambios"
          disabled={!editor.dirty || editor.busy}
          onPress={editor.discardChanges}
        />
        <ServerButton
          title={editor.edit.busy ? 'Guardando…' : 'Guardar permisos'}
          primary
          disabled={editor.submitDisabled || !editor.dirty}
          onPress={() => {
            if (editor.dirty) void editor.edit.submit();
          }}
        />
      </View>
    </View>
  );
}

function PermissionChoices({ editor }: { editor: Editor }) {
  return (
    <View style={styles.permissions}>
      {ROLE_PERMISSION_VALUES.map(permission => (
        <PermissionChoice
          key={permission}
          permission={permission}
          checked={editor.edit.permissions.includes(permission)}
          disabled={editor.controlsDisabled}
          onToggle={() => {
            const grants = editor.edit.permissions.filter(item => item !== permission);
            if (!editor.edit.permissions.includes(permission)) grants.push(permission);
            editor.edit.setPermissions(grants);
          }}
        />
      ))}
    </View>
  );
}

function PermissionChoice({
  permission,
  checked,
  disabled,
  onToggle,
}: {
  permission: RolePermission;
  checked: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  const hint = permissionDescriptions[permission] ?? 'Concesión explícita de este rol.';
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={permissionLabels[permission]}
      accessibilityHint={hint}
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={onToggle}
      style={styles.permission}>
      <View style={[styles.checkbox, checked && styles.checkboxChecked]}>
        {checked && (
          <Text style={styles.checkboxMark} accessible={false}>
            ✓
          </Text>
        )}
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.permissionLabel} allowFontScaling>
          {permissionLabels[permission]}
        </Text>
        {permissionDescriptions[permission] && (
          <Text style={styles.hint} allowFontScaling>
            {permissionDescriptions[permission]}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

function EditorFeedback({ editor }: { editor: Editor }) {
  const error =
    editor.edit.permissionsError ??
    editor.edit.versionError ??
    editor.edit.error?.message;
  const recovery = editor.currentRecovery;
  return (
    <>
      {error && <RoleFeedback message={error} />}
      {recovery?.status === 'required' && (
        <RoleFeedback
          message="Actualizá el catálogo para revisar los permisos actuales antes de guardar."
          status
        />
      )}
      {recovery?.status === 'reading' && (
        <RoleFeedback message="Leyendo los permisos actuales…" status />
      )}
      {recovery?.status === 'awaiting-more' && (
        <RoleFeedback
          message="Cargá más roles para encontrar el rol seleccionado."
          status
        />
      )}
      {recovery?.status === 'unavailable' && (
        <RoleFeedback message="El rol ya no está disponible en el catálogo." />
      )}
    </>
  );
}

function CatalogActions({
  state,
  editor,
}: {
  state: RolePermissionEditorCatalog;
  editor: Editor;
}) {
  const disabled = state.loading || state.loadingMore || editor.rowActionsDisabled;
  return (
    <View style={styles.actions}>
      {/* The catalog follows live role events. Reading it by hand is offered
          only while a role is being edited, where it compares the draft with
          what is saved, or after the catalog read failed. */}
      {(editor.selected || state.error) && (
        <ServerButton
          title="Consultar roles guardados"
          disabled={disabled}
          onPress={editor.refresh}
        />
      )}
      {state.hasMore && (
        <ServerButton
          title={state.loadingMore ? 'Cargando más roles…' : 'Cargar más roles'}
          disabled={disabled}
          onPress={editor.loadMore}
        />
      )}
    </View>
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
      style={status ? styles.status : styles.error}
      allowFontScaling>
      {message}
    </Text>
  );
}
