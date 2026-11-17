import { ActionToast } from '../../components/ui/ActionToast';
import {
  type RolePermission,
  type RolePermissionEditorCatalog,
  type ServerRole,
  useRolePermissionEditor,
} from '@discordia/shared';
import { ROLE_PERMISSION_VALUES } from '../../../../../packages/shared/src/roles/roles';
import { useEffect, useRef, useState } from 'react';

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
  manage_emojis:
    'Permite subir y eliminar los emojis personalizados del servidor.',
  mention_everyone: 'Habilita menciones a roles y @everyone.',
};

const permissionGroups = {
  'Administración y seguridad': [
    'administrator',
    'manage_roles',
    'ban_members',
  ],
  'Canales y mensajes': [
    'view_channels',
    'manage_channels',
    'send_messages',
    'add_reactions',
    'manage_messages',
    'mention_everyone',
    'manage_emojis',
  ],
  'Canales de voz': ['connect_voice', 'speak'],
  Invitaciones: ['create_invites'],
} satisfies Record<string, readonly RolePermission[]>;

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

export function PermissionEditorPanel({
  editor,
  onDiscard = editor.discardChanges,
}: {
  editor: Editor;
  onDiscard?: () => void;
}) {
  const role = editor.selected;
  if (!role) return null;
  return (
    <section
      className="roles-panel__permission-editor"
      aria-label={`Permisos de ${role.name}`}
    >
      <h3>Permisos</h3>
      <DiscardNotice editor={editor} onDiscard={onDiscard} />
      <PermissionChoices editor={editor} />
      <EditorFeedback editor={editor} />
      <PermissionEditorActions editor={editor} onDiscard={onDiscard} />
    </section>
  );
}

function DiscardNotice({
  editor,
  onDiscard,
}: {
  editor: Editor;
  onDiscard: () => void;
}) {
  if (!editor.discardRequested || !editor.dirty) return null;
  return (
    <div className="roles-panel__discard">
      <p className="roles-panel__status">
        Descartá los cambios antes de elegir otro rol.
      </p>
      <button
        className="roles-panel__secondary"
        type="button"
        onClick={onDiscard}
      >
        Descartar cambios
      </button>
    </div>
  );
}

function PermissionEditorActions({
  editor,
  onDiscard,
}: {
  editor: Editor;
  onDiscard: () => void;
}) {
  return (
    <>
      {editor.dirty && !editor.discardRequested && (
        <button
          className="roles-panel__secondary"
          type="button"
          disabled={editor.busy}
          onClick={onDiscard}
        >
          Descartar cambios
        </button>
      )}
      <button
        className="servers-primary"
        type="button"
        disabled={editor.submitDisabled || !editor.dirty}
        onClick={() => {
          if (!editor.submitDisabled && editor.dirty) void editor.edit.submit();
        }}
      >
        {editor.edit.busy ? 'Guardando permisos…' : 'Guardar permisos'}
      </button>
    </>
  );
}

function PermissionChoices({ editor }: { editor: Editor }) {
  return (
    <div className="roles-panel__permissions">
      {Object.entries(permissionGroups).map(([title, permissions]) => (
        <fieldset className="roles-panel__permission-group" key={title}>
          <legend>{title}</legend>
          {ROLE_PERMISSION_VALUES.filter((permission) =>
            (permissions as readonly RolePermission[]).includes(permission),
          ).map((permission) => (
            <label className="roles-panel__permission" key={permission}>
              <input
                type="checkbox"
                checked={editor.edit.permissions.includes(permission)}
                disabled={editor.controlsDisabled}
                aria-describedby={
                  permissionDescriptions[permission]
                    ? `role-permission-desc-${permission}`
                    : undefined
                }
                onChange={(event) => {
                  const grants = editor.edit.permissions.filter(
                    (item) => item !== permission,
                  );
                  if (event.currentTarget.checked) grants.push(permission);
                  editor.edit.setPermissions(grants);
                }}
              />
              <span className="roles-panel__permission-label">
                {permissionLabels[permission]}
              </span>
              {permissionDescriptions[permission] && (
                <span
                  id={`role-permission-desc-${permission}`}
                  className="roles-panel__permission-hint"
                >
                  {permissionDescriptions[permission]}
                </span>
              )}
            </label>
          ))}
        </fieldset>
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
      {(recovery?.status === 'required' || recovery?.status === 'ready') && (
        <p className="roles-panel__status" role="status">
          Recargá la página para revisar los permisos actuales antes de guardar.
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

/** Observe saves from the retained workspace, so reopening a role does not
 * replay its acknowledgement. The application toast survives section changes. */
export function PermissionSaveNotice({
  saved,
  visible: _visible,
}: {
  saved?: ServerRole;
  visible: boolean;
}) {
  const revision = saved ? saved.id + ':' + saved.version : undefined;
  const acknowledged = useRef(revision);
  const [notice, setNotice] = useState<string>();
  useEffect(() => {
    if (!revision || acknowledged.current === revision) return;
    acknowledged.current = revision;
    setNotice(revision);
  }, [revision]);
  return notice ? (
    <ActionToast
      key={notice}
      message="Cambios guardados correctamente."
      tone="success"
    />
  ) : null;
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
      {/* The catalog follows live role events. Reading it by hand is offered
          only while a role is being edited, where it compares the draft with
          what is saved, or after the catalog read failed. */}
      {(editor.selected || state.error) && (
        <button
          className="roles-panel__secondary"
          type="button"
          disabled={disabled}
          onClick={editor.refresh}
        >
          Consultar roles guardados
        </button>
      )}
      {state.hasMore && (
        <button type="button" disabled={disabled} onClick={editor.loadMore}>
          {state.loadingMore ? 'Cargando más roles…' : 'Cargar más roles'}
        </button>
      )}
    </div>
  );
}
