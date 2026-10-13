import type { RefObject } from 'react';
import { type useRoleCatalog, type ServerRole } from '@discordia/shared';
import { RoleMessage } from './RoleMessage';
import { PermissionEditorPanel } from './RolePermissionCatalog';
import type { useRolePermissionEditor } from '@discordia/shared';
type CatalogState = ReturnType<typeof useRoleCatalog>;
type RoleCatalogProps = {
  editor: ReturnType<typeof useRolePermissionEditor>;
  state: CatalogState;
  roles: readonly ServerRole[];
  deleteActionsDisabled: boolean;
  deletionBusy: boolean;
  freshCatalogRequired: boolean;
  actionRefs: RefObject<Map<string, HTMLButtonElement>>;
  refreshRef: RefObject<HTMLButtonElement | null>;
  onDelete: (role: ServerRole) => void;
  selectedRoleId: string | null;
  onSelectRole: (role: ServerRole) => void;
};

function RoleCatalogFeedback({
  state,
  roles,
  freshCatalogRequired,
}: Pick<RoleCatalogProps, 'state' | 'roles' | 'freshCatalogRequired'>) {
  const partial = state.loaded && !state.complete;
  return (
    <>
      {state.loading && <RoleMessage message="Cargando roles…" kind="status" />}
      {state.loaded && (
        <RoleMessage
          message={partial ? 'Catálogo parcial.' : 'Catálogo completo.'}
          kind="status"
        />
      )}
      {state.error && <RoleMessage message={state.error.message} />}
      {freshCatalogRequired && (
        <RoleMessage
          message="Actualizá y revisá el catálogo antes de volver a intentar esta eliminación."
          kind="status"
        />
      )}
      {roles.some((role) => role.isDefault) && (
        <p className="roles-panel__hint">
          Seleccioná otro rol por defecto antes de eliminar el rol actual.
        </p>
      )}
    </>
  );
}

export function RoleCatalog({
  editor,
  state,
  roles,
  deleteActionsDisabled,
  deletionBusy,
  freshCatalogRequired,
  actionRefs,
  refreshRef,
  onDelete,
  selectedRoleId,
  onSelectRole,
}: RoleCatalogProps) {
  const complete = state.loaded && state.complete;
  return (
    <section
      className="roles-panel__catalog"
      role="region"
      aria-label="Catálogo de roles"
      aria-busy={state.loading || state.loadingMore}
    >
      <h3>Catálogo de roles</h3>
      <RoleCatalogFeedback
        state={state}
        roles={roles}
        freshCatalogRequired={freshCatalogRequired}
      />
      <CatalogRows
        editor={editor}
        roles={roles}
        complete={complete}
        deleteActionsDisabled={deleteActionsDisabled}
        deletionBusy={deletionBusy}
        actionRefs={actionRefs}
        onDelete={onDelete}
        selectedRoleId={selectedRoleId}
        onSelectRole={onSelectRole}
      />
      <PermissionEditorPanel editor={editor} />
      <RoleCatalogActions
        editor={editor}
        state={state}
        deletionBusy={deletionBusy}
        freshCatalogRequired={freshCatalogRequired}
        refreshRef={refreshRef}
      />
    </section>
  );
}

type CatalogRowsProps = {
  editor: ReturnType<typeof useRolePermissionEditor>;
  roles: readonly ServerRole[];
  complete: boolean;
  deleteActionsDisabled: boolean;
  deletionBusy: boolean;
  actionRefs: RefObject<Map<string, HTMLButtonElement>>;
  onDelete: (role: ServerRole) => void;
  selectedRoleId: string | null;
  onSelectRole: (role: ServerRole) => void;
};

function CatalogRows(props: CatalogRowsProps) {
  if (!props.roles.length)
    return props.complete ? (
      <p className="roles-panel__empty">Todavía no hay roles.</p>
    ) : null;
  return (
    <ul className="roles-panel__list">
      {props.roles.map((role) => (
        <CatalogRow key={role.id} {...props} role={role} />
      ))}
    </ul>
  );
}

type CatalogRowProps = CatalogRowsProps & { role: ServerRole };

function CatalogRow(props: CatalogRowProps) {
  const { role } = props;
  return (
    <li className="roles-panel__role-row">
      <div className="roles-panel__role-copy">
        <span className="roles-panel__role-name">{role.name}</span>
        <span className="roles-panel__role-position">
          Posición {role.hierarchyPosition}
        </span>
        {role.isDefault && (
          <span className="roles-panel__default-mark">Rol por defecto</span>
        )}
      </div>
      <RoleRowActions {...props} />
    </li>
  );
}

function RoleRowActions(props: CatalogRowProps) {
  const { role, selectedRoleId, onSelectRole, deletionBusy, editor } = props;
  return (
    <>
      <button
        type="button"
        aria-label={`Ver miembros de ${role.name}`}
        aria-pressed={selectedRoleId === role.id}
        disabled={deletionBusy}
        onClick={() => onSelectRole(role)}
      >
        Ver miembros
      </button>
      <button
        className="roles-panel__secondary"
        type="button"
        aria-label={`Editar permisos de ${role.name}, posición ${role.hierarchyPosition}`}
        aria-pressed={editor.selected?.id === role.id}
        data-role-id={role.id}
        disabled={editor.rowActionsDisabled}
        onClick={() => editor.select(role)}
      >
        Editar permisos
      </button>
      <RoleDeleteAction {...props} />
    </>
  );
}

function RoleDeleteAction(props: CatalogRowProps) {
  const { role, actionRefs, deleteActionsDisabled, onDelete } = props;
  return (
    <>
      {!role.isDefault && (
        <button
          ref={(element) => {
            if (element) actionRefs.current.set(role.id, element);
            else actionRefs.current.delete(role.id);
          }}
          className="roles-panel__destructive"
          type="button"
          aria-label={'Eliminar rol ' + role.name.replace(/\s+/g, ' ')}
          disabled={deleteActionsDisabled}
          onClick={() => onDelete(role)}
        >
          Eliminar
        </button>
      )}
    </>
  );
}

type RoleCatalogActionsProps = {
  editor: ReturnType<typeof useRolePermissionEditor>;
  state: CatalogState;
  deletionBusy: boolean;
  freshCatalogRequired: boolean;
  refreshRef: RefObject<HTMLButtonElement | null>;
};

function RoleCatalogActions({
  editor,
  state,
  deletionBusy,
  freshCatalogRequired,
  refreshRef,
}: RoleCatalogActionsProps) {
  return (
    <div className="roles-panel__catalog-actions">
      <button
        ref={refreshRef}
        className="roles-panel__secondary"
        type="button"
        disabled={
          state.loading ||
          state.loadingMore ||
          deletionBusy ||
          editor.rowActionsDisabled
        }
        onClick={editor.refresh}
      >
        Actualizar roles
      </button>
      {state.hasMore && (
        <button
          type="button"
          disabled={
            state.loading ||
            state.loadingMore ||
            deletionBusy ||
            freshCatalogRequired
          }
          onClick={editor.loadMore}
        >
          {state.loadingMore ? 'Cargando más roles…' : 'Cargar más roles'}
        </button>
      )}
    </div>
  );
}
