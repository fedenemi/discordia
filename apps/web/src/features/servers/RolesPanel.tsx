import {
  useActionToastResult,
  useAuthSession,
  useCreateRole,
  useDefaultRole,
  useNamedRoleMembers,
  useRoleDeletionPresentation,
  useRolePermissionEditor,
  useRoleCatalog,
  useRoleOrderAuthority,
  useRoleOrdering,
  type MembershipAdapter,
  type ProfileNamesReader,
  type RoleMembersAdapter,
  type MemberRolesAdapter,
  type MemberRoleChangeResult,
  type RolesAdapter,
  type ServerRole,
} from '@discordia/shared';
import { RoleMembers } from './RoleMembers';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';

import { useRoleDeletionFocus } from './useRoleDeletionFocus';
import { RoleMessage } from './RoleMessage';
import { RoleCatalog } from './RolesCatalog';
import { PermissionSaveNotice } from './RolePermissionCatalog';
import { RoleConfirmation } from './RoleConfirmation';
import {
  RoleMemberAssignmentScope,
  useRoleMemberAssignment,
} from './RoleMemberPicker';
import './roles.css';

type Props = Readonly<{
  serverId: string;
  adapter: RolesAdapter & RoleMembersAdapter;
  memberRolesAdapter?: RolesAdapter & MemberRolesAdapter;
  membershipAdapter?: MembershipAdapter;
  namesReader?: ProfileNamesReader;
  ownAvatarUrl?: string | null;
  inline?: boolean;
  active?: boolean;
}>;
type CatalogState = ReturnType<typeof useRoleCatalog>;
type CreationState = ReturnType<typeof useCreateRole>;
type RoleSelection = Readonly<{ roleId: string; name: string }>;
type ScopedSelection = Readonly<{
  scope: string;
  selection: RoleSelection | null;
}>;
const adapterIds = new WeakMap<RolesAdapter, number>();
let nextAdapterId = 0;
const unavailableNamesReader: ProfileNamesReader = async () => new Map();

function adapterIdentity(adapter: RolesAdapter): number {
  const existing = adapterIds.get(adapter);
  if (existing !== undefined) return existing;
  const next = nextAdapterId + 1;
  nextAdapterId = next;
  adapterIds.set(adapter, next);
  return next;
}

export function RolesPanel({
  serverId,
  adapter,
  memberRolesAdapter,
  membershipAdapter,
  namesReader,
  ownAvatarUrl,
  inline,
  active = true,
}: Props) {
  const { session } = useAuthSession();
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const openPanel = () => {
    setOpened(true);
    setOpen(true);
  };
  const closePanel = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const workspaceKey = [
    serverId,
    adapterIdentity(adapter),
    session?.identity.userId ?? '',
    session?.identity.sessionId ?? '',
  ].join('\u0000');
  return (
    <div className="roles-panel-entry">
      {!inline && (
        <button
          ref={trigger}
          className="servers-primary"
          type="button"
          aria-expanded={open}
          onClick={openPanel}
        >
          Roles
        </button>
      )}
      {(inline || opened) && (
        <RoleMemberAssignmentScope
          key={workspaceKey}
          serverId={serverId}
          adapter={memberRolesAdapter}
          reader={namesReader}
        >
          <RolesWorkspace
            key={workspaceKey}
            serverId={serverId}
            adapter={adapter}
            memberRolesAdapter={memberRolesAdapter}
            membershipAdapter={membershipAdapter}
            namesReader={namesReader}
            ownAvatarUrl={ownAvatarUrl}
            inline={inline}
            open={inline ? active : open}
            onClose={closePanel}
          />
        </RoleMemberAssignmentScope>
      )}
    </div>
  );
}

/**
 * Keep the hook owner mounted after the first open so uncertain mutations and
 * confirmed deletions survive close/reopen. A delete is filtered by UUID from
 * both paged catalog data and the acknowledged create snapshot because either
 * can be stale and role names are not unique. Server, adapter, or logical-login
 * replacement starts a new presentation scope and retires older hook work.
 */
type WorkspaceContext = {
  assignmentBusy: boolean;
  defaultRole: ReturnType<typeof useDefaultRole>;
  ordering: ReturnType<typeof useRoleOrdering>;
  ownAvatarUrl?: string | null;
  editor: ReturnType<typeof useRolePermissionEditor>;
  catalog: CatalogState;
  presentation: ReturnType<typeof useRoleDeletionPresentation>;
  focus: ReturnType<typeof useRoleDeletionFocus>;
  members: ReturnType<typeof useNamedRoleMembers>;
  selectedRoleId: string | null;
  selectedRoleName?: string;
  onSelectRole: (role: ServerRole) => void;
  onClearSelection: () => void;
  onClose: () => void;
};

function useRoleSelection(serverId: string, open: boolean) {
  const { session } = useAuthSession();
  const scope = `${serverId}\u0000${session?.identity.userId ?? ''}\u0000${session?.identity.sessionId ?? ''}`;
  const [selectionState, setSelectionState] = useState<ScopedSelection>(() => ({
    scope,
    selection: null,
  }));
  if (selectionState.scope !== scope)
    setSelectionState({ scope, selection: null });
  const selected = selectionState.selection;
  const select = useCallback(
    (role: ServerRole) =>
      setSelectionState({
        scope,
        selection: { roleId: role.id, name: role.name },
      }),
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

function RolesWorkspace({
  serverId,
  adapter,
  memberRolesAdapter,
  membershipAdapter,
  namesReader = unavailableNamesReader,
  ownAvatarUrl,
  open,
  onClose,
  inline,
}: Props & { open: boolean; onClose: () => void }) {
  const assignment = useRoleMemberAssignment();
  const assignmentBusy = Boolean(assignment?.assignments.busy);
  const { catalog, editor, presentation, defaultRole, ordering } =
    useRoleWorkspaceData(
      serverId,
      adapter,
      assignmentBusy,
      membershipAdapter,
      memberRolesAdapter,
    );
  useActionToastResult(
    presentation.deletion.deleted,
    'Rol eliminado correctamente.',
  );
  const memberView = useRoleMemberView(
    serverId,
    adapter,
    namesReader,
    open,
    presentation,
  );
  useAssignedMemberRefresh(assignment?.assignments.lastMutation, memberView);
  const focus = useRoleDeletionFocus({
    open,
    catalog,
    presentation,
    focusOnOpen: !inline,
  });
  return (
    <>
      <PermissionSaveNotice
        saved={editor.saved}
        visible={open && !presentation.accessError}
      />
      {open && (
        <RolesWorkspaceView
          inline={inline}
          context={{
            catalog,
            assignmentBusy,
            defaultRole,
            ordering,
            editor,
            presentation,
            focus,
            ...memberView,
            onClose,
            ownAvatarUrl,
          }}
        />
      )}
    </>
  );
}

/** Combine existing mutation owners without changing their recovery contracts.
 * A deletion intent fences permission editing; permission writes and dirty drafts
 * fence deletion. Confirmed deletion retires only that UUID's permission view.
 */
function useRoleWorkspaceData(
  serverId: string,
  adapter: RolesAdapter,
  assignmentBusy: boolean,
  membershipAdapter?: MembershipAdapter,
  memberRolesAdapter?: MemberRolesAdapter,
) {
  const defaultRole = useDefaultRole(serverId, adapter);
  const catalog = defaultRoleCatalog(defaultRole);
  const authority = useRoleOrderAuthority({
    serverId,
    roles: catalog.roles,
    catalogComplete: catalog.complete,
    catalogAccessVersion: catalog.accessVersion,
    membership: membershipAdapter,
    assignments: memberRolesAdapter,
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
  useActionToastResult(
    defaultRole.selectedDefault,
    'Rol predeterminado actualizado.',
  );
  const deletion = useRoleDeletionPresentation(
    serverId,
    adapter,
    catalog,
    creation,
  );
  const editor = useRolePermissionEditor({
    adapter,
    catalog,
    roles: deletion.roles,
    creationBusy:
      creation.busy ||
      deletion.deletion.busy ||
      Boolean(deletion.intent) ||
      defaultRole.busy ||
      assignmentBusy ||
      ordering.pending,
  });
  const deletedId = deletion.deletion.deleted?.id;
  const selectedPermissionId = editor.selected?.id;
  const discardPermissions = editor.discard;
  useEffect(() => {
    if (deletedId && deletedId === selectedPermissionId) discardPermissions();
  }, [deletedId, selectedPermissionId, discardPermissions]);
  const presentation = {
    ...deletion,
    accessError: deletion.accessError ?? editor.accessError,
  };
  return { catalog, editor, presentation, defaultRole, ordering };
}

/** Reuse the default setting's bounded reads for the entire role workspace.
 * A failed read never establishes completeness, including failed reconciliation
 * after a successful default change. Both views observe the same default marker.
 */
function defaultRoleCatalog(
  state: ReturnType<typeof useDefaultRole>,
): CatalogState {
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

/** Reconcile the represented role-member list after an acknowledged addition.
 * Keep deferred feedback until that role is visible, and never infer a commit
 * from the assignment refresh or retry a mutation when reconciliation fails.
 */
function useAssignedMemberRefresh(
  change: MemberRoleChangeResult | undefined,
  view: ReturnType<typeof useRoleMemberView>,
) {
  const handled = useRef<MemberRoleChangeResult | undefined>(undefined);
  useEffect(() => {
    if (
      !change ||
      change === handled.current ||
      change.roleId !== view.selectedRoleId
    )
      return;
    handled.current = change;
    if (change.assigned) void view.members.refresh();
  }, [change, view.selectedRoleId, view.members.refresh]);
}

/** Member reads follow explicit selection and retire when confirmation hides them.
 * A deleted UUID cannot leave its cached assignments visible after reconciliation.
 */
function useRoleMemberView(
  serverId: string,
  adapter: RolesAdapter & RoleMembersAdapter,
  namesReader: ProfileNamesReader,
  open: boolean,
  presentation: ReturnType<typeof useRoleDeletionPresentation>,
) {
  const selection = useRoleSelection(serverId, open);
  const selectedRoleId =
    presentation.accessError ||
    presentation.intent ||
    presentation.deletion.busy
      ? null
      : selection.roleId;
  const members = useNamedRoleMembers(
    serverId,
    selectedRoleId,
    adapter,
    namesReader,
  );
  const selectedRoleName = selection.selected
    ? (presentation.roles.find((role) => role.id === selection.selected?.roleId)
        ?.name ?? selection.selected.name)
    : undefined;
  const deletedId = presentation.deletion.deleted?.id;
  const selectedId = selection.selected?.roleId;
  const clear = selection.clear;
  useEffect(() => {
    if (deletedId && deletedId === selectedId) clear();
  }, [deletedId, selectedId, clear]);
  return {
    members,
    selectedRoleId,
    selectedRoleName,
    onSelectRole: selection.select,
    onClearSelection: clear,
  };
}

function RolesWorkspaceView({
  context,
  inline,
}: {
  context: WorkspaceContext;
  inline?: boolean;
}) {
  const { presentation, focus, onClose, onClearSelection } = context;
  const { intent, deletion, creation } = presentation;
  const close = () => {
    presentation.cancel();
    context.ordering.cancel();
    focus.focusRequest.current = undefined;
    onClearSelection();
    onClose();
  };
  const cancel = () => {
    if (context.ordering.intent && !context.ordering.busy) {
      context.ordering.cancel();
      return;
    }
    if (!intent || deletion.busy) return;
    focus.focusRequest.current = { kind: 'role', roleId: intent.id };
    presentation.cancel();
  };
  if (inline)
    return <InlineRolesWorkspace context={context} onCancel={cancel} />;
  return (
    <RoleDialog
      closeButtonRef={focus.closeButton}
      onClose={close}
      onEscape={intent || context.ordering.intent ? cancel : close}
      closeDisabled={
        creation.busy ||
        deletion.busy ||
        context.ordering.busy ||
        context.assignmentBusy ||
        (context.editor.busy && !presentation.accessError)
      }
    >
      <RoleDeletionFeedback presentation={presentation} />
      <RolesWorkspaceContent context={context} onCancel={cancel} />
    </RoleDialog>
  );
}

function InlineRolesWorkspace({
  context,
  onCancel,
}: {
  context: WorkspaceContext;
  onCancel: () => void;
}) {
  const { presentation, focus } = context;
  return (
    <section
      className="roles-panel-inline"
      aria-label="Roles del servidor"
      ref={focus.panel}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (
          event.key === 'Escape' &&
          (presentation.intent || context.ordering.intent) &&
          !presentation.deletion.busy &&
          !context.ordering.busy
        ) {
          event.preventDefault();
          onCancel();
        }
      }}
    >
      <RoleDeletionFeedback presentation={presentation} />
      <RolesWorkspaceContent context={context} onCancel={onCancel} />
    </section>
  );
}

function RoleDeletionFeedback({
  presentation,
}: {
  presentation: ReturnType<typeof useRoleDeletionPresentation>;
}) {
  const { intent, deletion, accessError } = presentation;
  if (intent || accessError) return null;
  return (
    <>
      {deletion.uncertain && (
        <RoleMessage
          kind="status"
          message="La eliminación anterior pudo haberse completado. Recargá la página y revisá el resultado antes de volver a intentarlo."
        />
      )}
      {deletion.error && <RoleMessage message={deletion.error.message} />}
      {deletion.refreshError && (
        <RoleMessage message={deletion.refreshError.message} />
      )}
    </>
  );
}

function RolesWorkspaceContent({
  context,
  onCancel,
}: {
  context: WorkspaceContext;
  onCancel: () => void;
}) {
  const { presentation, focus } = context;
  const { accessError, intent, deletion, confirmation, freshCatalogRequired } =
    presentation;
  if (accessError) return <RoleMessage message={accessError.message} />;
  if (intent)
    return (
      <RoleConfirmation
        role={intent}
        state={deletion}
        value={confirmation}
        field={focus.confirmationField}
        disabled={freshCatalogRequired}
        onChange={presentation.edit}
        onCancel={onCancel}
        onConfirm={presentation.confirm}
      />
    );
  return <RolesCatalogContent context={context} />;
}

function permissionOrReadLocked({
  editor,
  catalog,
  defaultRole,
  assignmentBusy,
  ordering,
}: WorkspaceContext) {
  return (
    editor.busy ||
    editor.dirty ||
    catalog.loading ||
    catalog.loadingMore ||
    defaultRole.busy ||
    assignmentBusy ||
    ordering.pending
  );
}

function RolesCatalogContent({ context }: { context: WorkspaceContext }) {
  const {
    presentation,
    focus,
    catalog,
    members,
    selectedRoleId,
    selectedRoleName,
    onSelectRole,
  } = context;
  const { creation, deletion, roles, freshCatalogRequired } = presentation;
  const permissionOrReadBusy = permissionOrReadLocked(context);
  return (
    <>
      <RoleCatalog
        state={catalog}
        editor={context.editor}
        defaultRole={context.defaultRole}
        roles={roles}
        deleteActionsDisabled={
          creation.busy ||
          deletion.busy ||
          freshCatalogRequired ||
          permissionOrReadBusy
        }
        deletionBusy={deletion.busy || context.ordering.pending}
        freshCatalogRequired={freshCatalogRequired}
        ordering={context.ordering}
        orderActionsDisabled={
          creation.busy ||
          deletion.busy ||
          freshCatalogRequired ||
          context.editor.busy ||
          context.editor.dirty ||
          context.defaultRole.busy ||
          context.assignmentBusy ||
          catalog.loading ||
          catalog.loadingMore
        }
        actionRefs={focus.deleteActions}
        catalogRef={focus.catalog}
        onDelete={(role) => {
          if (!permissionOrReadBusy) presentation.select(role);
        }}
        selectedRoleId={selectedRoleId}
        onSelectRole={onSelectRole}
        onClearSelection={context.onClearSelection}
        members={
          selectedRoleId && selectedRoleName ? (
            <RoleMembers
              state={members}
              roleName={selectedRoleName}
              disabled={deletion.busy || context.ordering.pending}
              role={context.editor.selected}
              assignmentDisabled={
                deletion.busy ||
                creation.busy ||
                context.editor.busy ||
                context.editor.dirty ||
                context.defaultRole.busy ||
                catalog.loading ||
                catalog.loadingMore ||
                context.ordering.pending
              }
              ownAvatarUrl={context.ownAvatarUrl}
            />
          ) : null
        }
        creation={
          <RoleCreation
            state={creation}
            field={focus.field}
            disabled={
              deletion.busy ||
              context.editor.busy ||
              context.defaultRole.busy ||
              context.assignmentBusy ||
              context.ordering.pending
            }
          />
        }
      />
    </>
  );
}

type RoleDialogProps = {
  onClose: () => void;
  onEscape: () => void;
  closeDisabled: boolean;
  closeButtonRef: RefObject<HTMLButtonElement | null>;
  children: ReactNode;
};

function RoleDialog({
  onClose,
  onEscape,
  closeDisabled,
  closeButtonRef,
  children,
}: RoleDialogProps) {
  useEffect(() => {
    closeButtonRef.current?.focus();
  }, []);
  return (
    <div className="roles-panel__backdrop">
      <section
        className="roles-panel__dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="roles-panel-title"
        onKeyDown={(event) =>
          handleRoleDialogKeyDown(event, closeDisabled, onEscape)
        }
      >
        <header className="roles-panel__header">
          <h2 id="roles-panel-title">Roles del servidor</h2>
          <button
            ref={closeButtonRef}
            className="roles-panel__secondary"
            type="button"
            disabled={closeDisabled}
            onClick={onClose}
          >
            Cerrar roles
          </button>
        </header>
        {children}
      </section>
    </div>
  );
}

function handleRoleDialogKeyDown(
  event: KeyboardEvent<HTMLElement>,
  closeDisabled: boolean,
  onEscape: () => void,
): void {
  if (event.key === 'Escape' && !closeDisabled) {
    event.preventDefault();
    onEscape();
    return;
  }
  if (event.key !== 'Tab') return;
  const controls = event.currentTarget.querySelectorAll<HTMLElement>(
    'button:not(:disabled), input:not(:disabled)',
  );
  const first = controls.item(0);
  const last = controls.item(controls.length - 1);
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first?.focus();
  }
}

type RoleCreationProps = {
  state: CreationState;
  field: RefObject<HTMLInputElement | null>;
  disabled: boolean;
};

/** The plus opens a retained draft. Success collapses it without resetting the
 * acknowledged snapshot; only a new click consents to another creation attempt.
 */
function RoleCreation({ state, field, disabled }: RoleCreationProps) {
  const [creating, setCreating] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    setCreating(false);
    requestAnimationFrame(() => trigger.current?.focus());
  };
  useEffect(() => {
    if (creating && state.created && !state.busy) {
      setCreating(false);
      requestAnimationFrame(() => trigger.current?.focus());
    }
  }, [creating, state.created, state.busy]);
  return (
    <li className="roles-panel__create-row">
      {creating && !state.created ? (
        <RoleCreateForm
          state={state}
          field={field}
          disabled={disabled}
          onCancel={close}
          onDismiss={() => setCreating(false)}
        />
      ) : (
        <button
          ref={trigger}
          className="roles-panel__add-role"
          type="button"
          aria-label="Crear rol"
          disabled={disabled || state.busy}
          onClick={() => {
            if (state.created) state.reset();
            setCreating(true);
            requestAnimationFrame(() => field.current?.focus());
          }}
        >
          <span aria-hidden="true">+</span>
        </button>
      )}
      {state.refreshError && (
        <RoleMessage message={state.refreshError.message} />
      )}
    </li>
  );
}

type RoleCreateFormProps = {
  state: CreationState;
  field: RefObject<HTMLInputElement | null>;
  disabled: boolean;
  onCancel: () => void;
  onDismiss: () => void;
};

/** Outside pointer presses dismiss only the creation UI, preserving its draft
 * and uncertainty state. Do not steal focus from the control being clicked, or
 * dismiss while a write is pending. Presses within recovery controls stay local.
 */
function useRoleCreationDismiss(
  form: RefObject<HTMLFormElement | null>,
  disabled: boolean,
  onDismiss: () => void,
) {
  useEffect(() => {
    if (disabled) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !form.current?.contains(event.target))
        onDismiss();
    };
    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [form, disabled, onDismiss]);
}

function RoleCreateForm({
  state,
  field,
  disabled: deletionBusy,
  onCancel,
  onDismiss,
}: RoleCreateFormProps) {
  const form = useRef<HTMLFormElement>(null);
  useRoleCreationDismiss(form, state.busy || deletionBusy, onDismiss);
  const disabled =
    deletionBusy || state.busy || (state.uncertain && !state.acknowledged);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!disabled && !state.created) void state.submit();
  };
  return (
    <form
      ref={form}
      className="roles-panel__form"
      onSubmit={submit}
      aria-busy={state.busy}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.nativeEvent.isComposing && !state.busy && !deletionBusy)
          onCancel();
      }}
    >
      <div className="roles-panel__create-name">
        <input
          ref={field}
          id="role-name"
          type="text"
          placeholder="Nombre del rol"
          aria-label="Nombre del rol"
          aria-keyshortcuts="Enter Escape"
          enterKeyHint="done"
          readOnly={Boolean(state.created) || state.busy || deletionBusy}
          value={state.name}
          aria-invalid={Boolean(state.nameError)}
          aria-describedby={state.nameError ? 'role-name-error' : undefined}
          onChange={(event) => state.setName(event.currentTarget.value)}
        />
      </div>
      {state.nameError && (
        <RoleMessage id="role-name-error" message={state.nameError} />
      )}
      {state.uncertain && !state.created && (
        <label className="roles-panel__acknowledgement">
          <input
            type="checkbox"
            checked={state.acknowledged}
            onChange={(event) =>
              state.setAcknowledged(event.currentTarget.checked)
            }
          />
          Reconozco que puedo crear un rol duplicado
        </label>
      )}
      {state.error && <RoleMessage message={state.error.message} />}
    </form>
  );
}
