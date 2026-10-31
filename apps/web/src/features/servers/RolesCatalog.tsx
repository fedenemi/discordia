import { useId, useRef, type ReactNode, type RefObject } from 'react';
import {
  type useRoleCatalog,
  type useRoleOrdering,
  type ServerRole,
} from '@discordia/shared';
import { RoleMessage } from './RoleMessage';
import { PermissionEditorPanel } from './RolePermissionCatalog';
import type {
  useRolePermissionEditor,
  useDefaultRole,
} from '@discordia/shared';
import { DefaultRoleOption } from './DefaultRolePanel';
import { RoleOrderControls, RoleOrderFeedback } from './RoleOrderControls';
type CatalogState = ReturnType<typeof useRoleCatalog>;
type RoleCatalogProps = {
  defaultRole: ReturnType<typeof useDefaultRole>;
  editor: ReturnType<typeof useRolePermissionEditor>;
  state: CatalogState;
  roles: readonly ServerRole[];
  deleteActionsDisabled: boolean;
  deletionBusy: boolean;
  freshCatalogRequired: boolean;
  ordering: ReturnType<typeof useRoleOrdering>;
  orderActionsDisabled: boolean;
  actionRefs: RefObject<Map<string, HTMLButtonElement>>;
  catalogRef: RefObject<HTMLElement | null>;
  onDelete: (role: ServerRole) => void;
  selectedRoleId: string | null;
  onSelectRole: (role: ServerRole) => void;
  onClearSelection: () => void;
  members: ReactNode;
  creation: ReactNode;
};

function RoleCatalogFeedback({
  state,
  freshCatalogRequired,
  ordering,
}: Pick<RoleCatalogProps, 'state' | 'freshCatalogRequired' | 'ordering'>) {
  return (
    <>
      {state.loading && <RoleMessage message="Cargando roles…" kind="status" />}
      {state.error && <RoleMessage message={state.error.message} />}
      {freshCatalogRequired && (
        <RoleMessage
          message="Recargá la página y revisá el catálogo antes de volver a intentar esta eliminación."
          kind="status"
        />
      )}
      <RoleOrderFeedback ordering={ordering} />
    </>
  );
}

export function RoleCatalog({
  editor,
  defaultRole,
  state,
  roles,
  deleteActionsDisabled,
  deletionBusy,
  freshCatalogRequired,
  ordering,
  orderActionsDisabled,
  actionRefs,
  catalogRef,
  onDelete,
  selectedRoleId,
  onSelectRole,
  onClearSelection,
  members,
  creation,
}: RoleCatalogProps) {
  const complete = state.loaded && state.complete;
  return (
    <section
      ref={catalogRef}
      tabIndex={-1}
      className="roles-panel__catalog roles-panel__catalog--list"
      role="region"
      aria-label="Catálogo de roles"
      aria-busy={state.loading || state.loadingMore}
    >
      <RoleCatalogFeedback
        state={state}
        freshCatalogRequired={freshCatalogRequired}
        ordering={ordering}
      />
      <CatalogRows
        defaultRole={defaultRole}
        editor={editor}
        roles={roles}
        complete={complete}
        deleteActionsDisabled={deleteActionsDisabled}
        deletionBusy={deletionBusy}
        ordering={ordering}
        orderActionsDisabled={orderActionsDisabled}
        actionRefs={actionRefs}
        onDelete={onDelete}
        selectedRoleId={selectedRoleId}
        onSelectRole={onSelectRole}
        onClearSelection={onClearSelection}
        members={members}
        creation={creation}
      />
      <RoleCatalogActions
        editor={editor}
        state={state}
        deletionBusy={deletionBusy}
        freshCatalogRequired={freshCatalogRequired}
      />
    </section>
  );
}

type CatalogRowsProps = {
  defaultRole: ReturnType<typeof useDefaultRole>;
  editor: ReturnType<typeof useRolePermissionEditor>;
  roles: readonly ServerRole[];
  complete: boolean;
  deleteActionsDisabled: boolean;
  deletionBusy: boolean;
  ordering: ReturnType<typeof useRoleOrdering>;
  orderActionsDisabled: boolean;
  actionRefs: RefObject<Map<string, HTMLButtonElement>>;
  onDelete: (role: ServerRole) => void;
  selectedRoleId: string | null;
  onSelectRole: (role: ServerRole) => void;
  onClearSelection: () => void;
  members: ReactNode;
  creation: ReactNode;
};

function CatalogRows(props: CatalogRowsProps) {
  // Keep the captured editor reachable while a refreshed catalog is still paged.
  const selected = props.editor.selected;
  const roles =
    selected && !props.roles.some((role) => role.id === selected.id)
      ? [...props.roles, selected]
      : props.roles;
  return (
    <>
      {!roles.length && props.complete && (
        <p className="roles-panel__empty">Todavía no hay roles.</p>
      )}
      <ul className="roles-panel__list roles-panel__accordion">
        {roles.map((role) => (
          <CatalogRow key={role.id} {...props} role={role} />
        ))}
        {props.creation}
      </ul>
    </>
  );
}

type CatalogRowProps = CatalogRowsProps & { role: ServerRole };

/** One expanded role owns the shared permission draft and member read. Switching
 * roles or collapsing requires a clean draft. Discarding edits keeps the role
 * expanded and its member read selected.
 * This keeps paging and mutation recovery in the retained workspace owner.
 */
function CatalogRow(props: CatalogRowProps) {
  const { role, editor } = props;
  const panelId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const expanded = editor.selected?.id === role.id;
  const collapse = () => {
    if (editor.busy) return;
    editor.discard();
    props.onClearSelection();
    requestAnimationFrame(() => toggleRef.current?.focus());
  };
  return (
    <li className="roles-panel__role-row">
      <RoleSectionToggle
        {...props}
        panelId={panelId}
        toggleRef={toggleRef}
        expanded={expanded}
        toggle={() => {
          if (expanded) collapse();
          else {
            editor.select(role);
            if (!editor.dirty) props.onSelectRole(role);
          }
        }}
      />
      <RoleOrderControls
        role={role}
        ordering={props.ordering}
        locked={props.orderActionsDisabled}
        roleFocusRef={toggleRef}
      />
      {expanded && (
        <div id={panelId} className="roles-panel__role-content">
          <PermissionEditorPanel
            editor={editor}
            onDiscard={() => {
              editor.discardChanges();
              requestAnimationFrame(() => toggleRef.current?.focus());
            }}
          />
          {props.selectedRoleId === role.id && props.members}
          <div className="roles-panel__role-footer">
            <DefaultRoleOption
              state={props.defaultRole}
              role={role}
              disabled={props.deleteActionsDisabled}
            />
            {props.roles.some((item) => item.id === role.id) && (
              <RoleDeleteAction {...props} />
            )}
          </div>
        </div>
      )}
    </li>
  );
}

type RoleSectionToggleProps = CatalogRowProps & {
  panelId: string;
  expanded: boolean;
  toggle: () => void;
  toggleRef: RefObject<HTMLButtonElement | null>;
};

function RoleSectionToggle(props: RoleSectionToggleProps) {
  const { role, editor, expanded } = props;
  return (
    <button
      ref={props.toggleRef}
      className="roles-panel__role-toggle"
      type="button"
      aria-label={`Miembros y permisos de ${role.name}, posición ${role.hierarchyPosition}${role.isDefault ? ', rol por defecto' : ''}`}
      aria-expanded={expanded}
      aria-controls={expanded ? props.panelId : undefined}
      disabled={
        props.deletionBusy ||
        editor.rowActionsDisabled ||
        (expanded && editor.dirty)
      }
      onClick={props.toggle}
    >
      <span className="roles-panel__role-copy">
        <span className="roles-panel__role-name">{role.name}</span>
        {role.isDefault && (
          <span className="roles-panel__default-mark">Rol por defecto</span>
        )}
      </span>
      <svg
        className="roles-panel__role-chevron"
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
    </button>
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
};

function RoleCatalogActions({
  editor,
  state,
  deletionBusy,
  freshCatalogRequired,
}: RoleCatalogActionsProps) {
  if (!state.hasMore) return null;
  return (
    <div className="roles-panel__catalog-actions">
      {state.hasMore && (
        <button
          type="button"
          disabled={
            state.loading ||
            state.loadingMore ||
            deletionBusy ||
            editor.rowActionsDisabled ||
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
