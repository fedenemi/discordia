import {
  type RolePermission,
  type RolePermissionEditorCatalog,
  type ServerRole,
  useRolePermissionEditor,
} from '@discordia/shared';
import { ROLE_PERMISSION_VALUES } from '../../../../../packages/shared/src/roles/roles';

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
  manage_messages: 'Administrar mensajes',
  manage_roles: 'Administrar roles',
  send_messages: 'Enviar mensajes',
  speak: 'Hablar en canales de voz',
  view_channels: 'Ver canales',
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
    <section
      className="roles-panel__catalog"
      role="region"
      aria-label="Catálogo de roles"
      aria-busy={catalog.loading || catalog.loadingMore}
    >
      <h3>Catálogo de roles</h3>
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
    </section>
  );
}

function CatalogFeedback({
  catalog,
}: {
  catalog: RolePermissionEditorCatalog;
}) {
  return (
    <>
      {catalog.loading && (
        <p className="roles-panel__status" role="status">
          Cargando roles…
        </p>
      )}
      {catalog.error && (
        <p className="roles-panel__error" role="alert">
          {catalog.error.message}
        </p>
      )}
      {catalog.loaded && (
        <p className="roles-panel__status" role="status">
          {catalog.complete ? 'Catálogo completo.' : 'Catálogo parcial.'}
        </p>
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
    return complete ? (
      <p className="roles-panel__empty">Todavía no hay roles.</p>
    ) : null;
  return (
    <ul className="roles-panel__list">
      {roles.map((role) => (
        <li className="roles-panel__role-row" key={role.id}>
          <span className="roles-panel__role-name">{role.name}</span>
          <span className="roles-panel__role-position">
            Posición {role.hierarchyPosition}
          </span>
          <div className="roles-panel__member-actions">
            <button
              className="roles-panel__secondary"
              type="button"
              aria-label={`Ver miembros de ${role.name}`}
              aria-pressed={selectedMemberRoleId === role.id}
              onClick={() => onSelectMembers(role)}
            >
              Ver miembros
            </button>
            <button
              className="roles-panel__secondary"
              type="button"
              aria-label={`Editar permisos de ${role.name}, posición ${role.hierarchyPosition}`}
              aria-pressed={selectedId === role.id}
              data-role-id={role.id}
              disabled={disabled}
              onClick={() => onSelect(role)}
            >
              Editar permisos
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function PermissionEditorPanel({ editor }: { editor: Editor }) {
  const role = editor.selected;
  if (!role) return null;
  return (
    <section
      className="roles-panel__permission-editor"
      aria-label={`Permisos de ${role.name}`}
    >
      <h3>Permisos de {role.name}</h3>
      <p className="roles-panel__hint">
        Posición jerárquica: {role.hierarchyPosition}
      </p>
      <p className="roles-panel__hint">
        Son concesiones explícitas del rol. El servidor vuelve a comprobar cada
        cambio.
      </p>
      <DiscardNotice editor={editor} />
      <PermissionChoices editor={editor} />
      <EditorFeedback editor={editor} />
      {editor.saved && <SavedPermissions role={editor.saved} />}
      <PermissionEditorActions editor={editor} />
    </section>
  );
}

function DiscardNotice({ editor }: { editor: Editor }) {
  if (!editor.discardRequested || !editor.dirty) return null;
  return (
    <div className="roles-panel__discard">
      <p className="roles-panel__status">
        Descartá los cambios antes de elegir otro rol.
      </p>
      <button
        className="roles-panel__secondary"
        type="button"
        onClick={editor.discard}
      >
        Descartar cambios
      </button>
    </div>
  );
}

function PermissionEditorActions({ editor }: { editor: Editor }) {
  return (
    <>
      <button
        className="roles-panel__secondary"
        type="button"
        disabled={editor.rebaseDisabled}
        onClick={editor.useSaved}
      >
        Usar permisos guardados
      </button>
      <button
        className="servers-primary"
        type="button"
        disabled={editor.submitDisabled}
        onClick={() => void editor.edit.submit()}
      >
        {editor.edit.busy ? 'Guardando permisos…' : 'Guardar permisos'}
      </button>
    </>
  );
}

function PermissionChoices({ editor }: { editor: Editor }) {
  return (
    <div className="roles-panel__permissions">
      {ROLE_PERMISSION_VALUES.map((permission) => (
        <label className="roles-panel__permission" key={permission}>
          <input
            type="checkbox"
            checked={editor.edit.permissions.includes(permission)}
            disabled={editor.controlsDisabled}
            onChange={(event) => {
              const grants = editor.edit.permissions.filter(
                (item) => item !== permission,
              );
              if (event.currentTarget.checked) grants.push(permission);
              editor.edit.setPermissions(grants);
            }}
          />
          {permissionLabels[permission]}
        </label>
      ))}
    </div>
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
      {error && (
        <p className="roles-panel__error" role="alert">
          {error}
        </p>
      )}
      {recovery?.status === 'required' && (
        <p className="roles-panel__status" role="status">
          Actualizá el catálogo para revisar los permisos actuales antes de
          guardar.
        </p>
      )}
      {recovery?.status === 'reading' && (
        <p className="roles-panel__status" role="status">
          Leyendo los permisos actuales…
        </p>
      )}
      {recovery?.status === 'awaiting-more' && (
        <p className="roles-panel__status" role="status">
          Cargá más roles para encontrar el rol seleccionado.
        </p>
      )}
      {recovery?.status === 'unavailable' && (
        <p className="roles-panel__error" role="alert">
          El rol ya no está disponible en el catálogo.
        </p>
      )}
    </>
  );
}

function SavedPermissions({ role }: { role: ServerRole }) {
  return (
    <section
      className="roles-panel__saved"
      role="region"
      aria-label="Permisos guardados"
    >
      <p className="roles-panel__status" role="status">
        Permisos guardados correctamente. Versión {role.version}.
      </p>
      <h4>Permisos guardados · versión {role.version}</h4>
      {role.permissions.length ? (
        <ul>
          {role.permissions.map((permission) => (
            <li key={permission}>{permissionLabels[permission]}</li>
          ))}
        </ul>
      ) : (
        <p>Sin permisos explícitos.</p>
      )}
    </section>
  );
}

function CatalogActions({
  state,
  editor,
}: {
  state: RolePermissionEditorCatalog;
  editor: Editor;
}) {
  const disabled =
    state.loading || state.loadingMore || editor.rowActionsDisabled;
  return (
    <div className="roles-panel__catalog-actions">
      <button
        className="roles-panel__secondary"
        type="button"
        disabled={disabled}
        onClick={editor.refresh}
      >
        Actualizar roles
      </button>
      {state.hasMore && (
        <button type="button" disabled={disabled} onClick={editor.loadMore}>
          {state.loadingMore ? 'Cargando más roles…' : 'Cargar más roles'}
        </button>
      )}
    </div>
  );
}
