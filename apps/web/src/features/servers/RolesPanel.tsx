import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  mergeRoleCatalog,
  useAuthSession,
  useCreateRole,
  useRoleCatalog,
  useRolePermissionEditor,
  type RoleError,
  type RolesAdapter,
} from '@discordia/shared';
import { RolePermissionCatalog } from './RolePermissionCatalog';
import './roles.css';

type Props = Readonly<{ serverId: string; adapter: RolesAdapter }>;
type CreationState = ReturnType<typeof useCreateRole>;

export function RolesPanel({ serverId, adapter }: Props) {
  const workspaceKey = useWorkspaceKey(serverId, adapter);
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
  return (
    <div className="roles-panel-entry">
      <button
        ref={trigger}
        className="servers-primary"
        type="button"
        aria-expanded={open}
        onClick={openPanel}
      >
        Roles
      </button>
      {opened && (
        <RolesWorkspace
          key={workspaceKey}
          serverId={serverId}
          adapter={adapter}
          open={open}
          onClose={closePanel}
        />
      )}
    </div>
  );
}

function useWorkspaceKey(serverId: string, adapter: RolesAdapter): string {
  const { session } = useAuthSession();
  const identity = useRef({ adapter, version: 0 });
  if (identity.current.adapter !== adapter)
    identity.current = { adapter, version: identity.current.version + 1 };
  return [
    serverId,
    session?.identity.userId ?? 'signed-out',
    session?.identity.sessionId ?? 'signed-out',
    identity.current.version,
  ].join(':');
}

/**
 * Keep this owner mounted after the first open so closing the panel cannot
 * reset creation or permission-editor state. Catalog pages are separate
 * snapshots; the confirmed response is merged for visibility without advancing
 * the cursor, and terminal access loss hides both cached rows and that snapshot.
 */
function RolesWorkspace({
  serverId,
  adapter,
  open,
  onClose,
}: Props & { open: boolean; onClose: () => void }) {
  const catalog = useRoleCatalog(serverId, adapter);
  const creation = useCreateRole(serverId, adapter, () => catalog.refresh());
  const field = useRef<HTMLInputElement>(null);
  const availableRoles = mergeRoleCatalog(catalog.roles, creation.created);
  const editor = useRolePermissionEditor({
    adapter,
    catalog,
    roles: availableRoles,
    creationBusy: creation.busy,
  });
  const { accessError, roles } = resolveWorkspaceRoleState(
    catalog,
    creation,
    editor.accessError,
  );
  const accessLost = Boolean(accessError);
  useEffect(() => {
    if (open) field.current?.focus();
  }, [open]);
  return (
    <RoleDialog
      open={open}
      onClose={onClose}
      closeDisabled={creation.busy || (editor.busy && !accessLost)}
    >
      <RoleWorkspaceContents
        catalog={catalog}
        roles={roles}
        accessError={accessError}
        editor={editor}
        open={open}
        creation={creation}
        field={field}
      />
    </RoleDialog>
  );
}

function RoleWorkspaceContents({
  catalog,
  roles,
  accessError,
  editor,
  open,
  creation,
  field,
}: {
  catalog: ReturnType<typeof useRoleCatalog>;
  roles: ReturnType<typeof mergeRoleCatalog>;
  accessError?: RoleError;
  editor: ReturnType<typeof useRolePermissionEditor>;
  open: boolean;
  creation: CreationState;
  field: RefObject<HTMLInputElement | null>;
}) {
  if (accessError) return <RoleMessage message={accessError.message} />;
  return (
    <>
      <RolePermissionCatalog
        catalog={catalog}
        roles={roles}
        editor={editor}
        visible={open}
      />
      {open && (
        <RoleCreation
          state={creation}
          field={field}
          permissionBusy={editor.busy}
        />
      )}
    </>
  );
}

function resolveWorkspaceRoleState(
  catalog: ReturnType<typeof useRoleCatalog>,
  creation: CreationState,
  editingError?: RoleError,
) {
  const catalogError = isCatalogAccessLoss(catalog.error)
    ? catalog.error
    : undefined;
  const createLost =
    creation.error?.code === 'session_expired' ||
    creation.error?.code === 'unavailable';
  const editingLost =
    editingError?.code === 'session_expired' ||
    editingError?.code === 'unavailable';
  const accessError =
    catalogError ??
    (createLost ? creation.error : undefined) ??
    (editingLost ? editingError : undefined);
  return {
    accessError,
    roles: accessError ? [] : mergeRoleCatalog(catalog.roles, creation.created),
  };
}

function isCatalogAccessLoss(error?: RoleError): boolean {
  return (
    error?.code === 'session_expired' ||
    error?.code === 'forbidden' ||
    error?.code === 'unavailable'
  );
}

function RoleDialog({
  open,
  onClose,
  closeDisabled,
  children,
}: {
  open: boolean;
  onClose: () => void;
  closeDisabled: boolean;
  children: ReactNode;
}) {
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) closeButton.current?.focus();
  }, [open]);
  return (
    <div className="roles-panel__backdrop" hidden={!open}>
      <section
        className="roles-panel__dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="roles-panel-title"
        onKeyDown={(event) =>
          handleRoleDialogKeyDown(event, closeDisabled, onClose)
        }
      >
        <header className="roles-panel__header">
          <h2 id="roles-panel-title">Roles del servidor</h2>
          <button
            ref={closeButton}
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
  onClose: () => void,
): void {
  if (event.key === 'Escape' && !closeDisabled) {
    event.preventDefault();
    onClose();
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

function RoleCreation({
  state,
  field,
  permissionBusy,
}: {
  state: CreationState;
  field: RefObject<HTMLInputElement | null>;
  permissionBusy: boolean;
}) {
  return (
    <section className="roles-panel__creation">
      <h3>Crear un rol</h3>
      <p className="roles-panel__hint">
        El servidor decide qué permisos hacen falta para crear roles y confirma
        cada intento.
      </p>
      {state.created && (
        <div className="roles-panel__created">
          <RoleMessage
            message={`Rol ${state.created.name} creado.`}
            kind="status"
          />
          {state.refreshError && (
            <RoleMessage message={state.refreshError.message} />
          )}
          <button
            type="button"
            disabled={permissionBusy}
            onClick={() => state.reset()}
          >
            Crear otro rol
          </button>
        </div>
      )}
      <RoleCreateForm
        state={state}
        field={field}
        permissionBusy={permissionBusy}
      />
    </section>
  );
}

function RoleCreateForm({
  state,
  field,
  permissionBusy,
}: {
  state: CreationState;
  field: RefObject<HTMLInputElement | null>;
  permissionBusy: boolean;
}) {
  const disabled =
    permissionBusy || state.busy || (state.uncertain && !state.acknowledged);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!disabled) void state.submit();
  };
  return (
    <form className="roles-panel__form" onSubmit={submit}>
      <label htmlFor="role-name">Nombre del rol</label>
      <input
        ref={field}
        id="role-name"
        type="text"
        readOnly={Boolean(state.created) || state.busy || permissionBusy}
        value={state.name}
        aria-invalid={Boolean(state.nameError)}
        aria-describedby={state.nameError ? 'role-name-error' : undefined}
        onChange={(event) => state.setName(event.currentTarget.value)}
      />
      {state.nameError && (
        <RoleMessage id="role-name-error" message={state.nameError} />
      )}
      <RoleCreateRecoveryFeedback
        state={state}
        permissionBusy={permissionBusy}
      />
      {!state.created && (
        <button className="servers-primary" type="submit" disabled={disabled}>
          {state.busy ? 'Creando rol…' : 'Crear rol'}
        </button>
      )}
    </form>
  );
}

function RoleCreateRecoveryFeedback({
  state,
  permissionBusy,
}: {
  state: CreationState;
  permissionBusy: boolean;
}) {
  return (
    <>
      {state.uncertain && !state.created && (
        <label className="roles-panel__acknowledgement">
          <input
            type="checkbox"
            checked={state.acknowledged}
            disabled={permissionBusy || state.busy}
            onChange={(event) =>
              state.setAcknowledged(event.currentTarget.checked)
            }
          />
          Reconozco que puedo crear un rol duplicado
        </label>
      )}
      {state.error && <RoleMessage message={state.error.message} />}
    </>
  );
}

function RoleMessage({
  id,
  message,
  kind = 'error',
}: {
  id?: string;
  message?: string;
  kind?: 'error' | 'status';
}) {
  if (!message) return null;
  return (
    <p
      id={id}
      className={
        kind === 'status' ? 'roles-panel__status' : 'roles-panel__error'
      }
      role={kind === 'status' ? 'status' : 'alert'}
      aria-live={kind === 'status' ? 'polite' : 'assertive'}
    >
      {message}
    </p>
  );
}
