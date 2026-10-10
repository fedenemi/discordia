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
  useAuthSession,
  useCreateRole,
  useRoleDeletionPresentation,
  useRoleCatalog,
  type RolesAdapter,
} from '@discordia/shared';
import { useRoleDeletionFocus } from './useRoleDeletionFocus';
import { RoleMessage } from './RoleMessage';
import { RoleCatalog } from './RolesCatalog';
import { RoleConfirmation } from './RoleConfirmation';
import './roles.css';

type Props = Readonly<{ serverId: string; adapter: RolesAdapter }>;
type CatalogState = ReturnType<typeof useRoleCatalog>;
type CreationState = ReturnType<typeof useCreateRole>;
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

export function RolesPanel({ serverId, adapter }: Props) {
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

/**
 * Keep the hook owner mounted after the first open so uncertain mutations and
 * confirmed deletions survive close/reopen. A delete is filtered by UUID from
 * both paged catalog data and the acknowledged create snapshot because either
 * can be stale and role names are not unique. Server, adapter, or logical-login
 * replacement starts a new presentation scope and retires older hook work.
 */
type WorkspaceContext = {
  catalog: CatalogState;
  presentation: ReturnType<typeof useRoleDeletionPresentation>;
  focus: ReturnType<typeof useRoleDeletionFocus>;
  onClose: () => void;
};

function RolesWorkspace({
  serverId,
  adapter,
  open,
  onClose,
}: Props & { open: boolean; onClose: () => void }) {
  const catalog = useRoleCatalog(serverId, adapter);
  const creation = useCreateRole(serverId, adapter, () => catalog.refresh());
  const presentation = useRoleDeletionPresentation(
    serverId,
    adapter,
    catalog,
    creation,
  );
  const focus = useRoleDeletionFocus({ open, catalog, presentation });
  if (!open) return null;
  return (
    <RolesWorkspaceView context={{ catalog, presentation, focus, onClose }} />
  );
}

function RolesWorkspaceView({ context }: { context: WorkspaceContext }) {
  const { presentation, focus, onClose } = context;
  const { intent, deletion, creation } = presentation;
  const close = () => {
    presentation.cancel();
    focus.focusRequest.current = undefined;
    onClose();
  };
  const cancel = () => {
    if (!intent || deletion.busy) return;
    focus.focusRequest.current = { kind: 'role', roleId: intent.id };
    presentation.cancel();
  };
  return (
    <RoleDialog
      closeButtonRef={focus.closeButton}
      onClose={close}
      onEscape={intent ? cancel : close}
      closeDisabled={creation.busy || deletion.busy}
    >
      <RoleDeletionFeedback presentation={presentation} />
      <RolesWorkspaceContent context={context} onCancel={cancel} />
    </RoleDialog>
  );
}

function RoleDeletionFeedback({
  presentation,
}: {
  presentation: ReturnType<typeof useRoleDeletionPresentation>;
}) {
  const { intent, deletion, deletionStatus, accessError } = presentation;
  if (intent || accessError) return null;
  return (
    <>
      {deletionStatus && <RoleMessage message={deletionStatus} kind="status" />}
      {deletion.uncertain && (
        <RoleMessage
          kind="status"
          message="La eliminación anterior pudo haberse completado. Actualizá los roles y revisá el resultado antes de volver a intentarlo."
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

function RolesCatalogContent({ context }: { context: WorkspaceContext }) {
  const { presentation, focus, catalog } = context;
  const { creation, deletion, roles, freshCatalogRequired } = presentation;
  return (
    <>
      <RoleCatalog
        state={catalog}
        roles={roles}
        deleteActionsDisabled={
          creation.busy || deletion.busy || freshCatalogRequired
        }
        deletionBusy={deletion.busy}
        freshCatalogRequired={freshCatalogRequired}
        actionRefs={focus.deleteActions}
        refreshRef={focus.refreshButton}
        onDelete={presentation.select}
      />
      <RoleCreation
        state={creation}
        field={focus.field}
        disabled={deletion.busy}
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

function RoleCreation({ state, field, disabled }: RoleCreationProps) {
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
            disabled={disabled}
            onClick={() => state.reset()}
          >
            Crear otro rol
          </button>
        </div>
      )}
      <RoleCreateForm state={state} field={field} disabled={disabled} />
    </section>
  );
}

type RoleCreateFormProps = {
  state: CreationState;
  field: RefObject<HTMLInputElement | null>;
  disabled: boolean;
};

function RoleCreateForm({
  state,
  field,
  disabled: deletionBusy,
}: RoleCreateFormProps) {
  const disabled =
    deletionBusy || state.busy || (state.uncertain && !state.acknowledged);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void state.submit();
  };
  return (
    <form className="roles-panel__form" onSubmit={submit}>
      <label htmlFor="role-name">Nombre del rol</label>
      <input
        ref={field}
        id="role-name"
        type="text"
        readOnly={Boolean(state.created) || state.busy || deletionBusy}
        value={state.name}
        aria-invalid={Boolean(state.nameError)}
        aria-describedby={state.nameError ? 'role-name-error' : undefined}
        onChange={(event) => state.setName(event.currentTarget.value)}
      />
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
      {!state.created && (
        <button className="servers-primary" type="submit" disabled={disabled}>
          {state.busy ? 'Creando rol…' : 'Crear rol'}
        </button>
      )}
    </form>
  );
}
