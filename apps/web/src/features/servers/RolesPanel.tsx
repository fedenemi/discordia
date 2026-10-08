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
  useCreateRole,
  useRoleCatalog,
  type RoleError,
  type RolesAdapter,
  type ServerRole,
} from '@discordia/shared';
import './roles.css';

type Props = Readonly<{ serverId: string; adapter: RolesAdapter }>;
type CatalogState = ReturnType<typeof useRoleCatalog>;
type CreationState = ReturnType<typeof useCreateRole>;

export function RolesPanel({ serverId, adapter }: Props) {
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
 * Keep this owner mounted after the first open so collapsing the panel cannot
 * bypass Shared's uncertain-create acknowledgement. Catalog pages are separate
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
  const catalogAccessLost = isCatalogAccessLoss(catalog.error);
  const creationAccessLost =
    creation.error?.code === 'session_expired' ||
    creation.error?.code === 'unavailable';
  const accessError = catalogAccessLost
    ? catalog.error
    : creationAccessLost
      ? creation.error
      : undefined;
  const accessLost = Boolean(accessError);
  const roles = accessLost
    ? []
    : mergeRoleCatalog(catalog.roles, creation.created);
  useEffect(() => {
    if (open) field.current?.focus();
  }, [open]);
  if (!open) return null;
  return (
    <RoleDialog onClose={onClose} closeDisabled={creation.busy}>
      {accessLost ? (
        <RoleMessage message={accessError?.message} />
      ) : (
        <>
          <RoleCatalog state={catalog} roles={roles} />
          <RoleCreation state={creation} field={field} />
        </>
      )}
    </RoleDialog>
  );
}

function isCatalogAccessLoss(error?: RoleError): boolean {
  return (
    error?.code === 'session_expired' ||
    error?.code === 'forbidden' ||
    error?.code === 'unavailable'
  );
}

function RoleDialog({
  onClose,
  closeDisabled,
  children,
}: {
  onClose: () => void;
  closeDisabled: boolean;
  children: ReactNode;
}) {
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeButton.current?.focus();
  }, []);
  return (
    <div className="roles-panel__backdrop">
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

function RoleCatalog({
  state,
  roles,
}: {
  state: CatalogState;
  roles: readonly ServerRole[];
}) {
  const partial = state.loaded && !state.complete;
  const complete = state.loaded && state.complete;
  return (
    <section
      className="roles-panel__catalog"
      role="region"
      aria-label="Catálogo de roles"
      aria-busy={state.loading || state.loadingMore}
    >
      <h3>Catálogo de roles</h3>
      {state.loading && <RoleMessage message="Cargando roles…" kind="status" />}
      {state.loaded && (
        <RoleMessage
          message={partial ? 'Catálogo parcial.' : 'Catálogo completo.'}
          kind="status"
        />
      )}
      {state.error && <RoleMessage message={state.error.message} />}
      <CatalogRows roles={roles} complete={complete} />
      <RoleCatalogActions state={state} />
    </section>
  );
}

function CatalogRows({
  roles,
  complete,
}: {
  roles: readonly ServerRole[];
  complete: boolean;
}) {
  if (roles.length > 0) {
    return (
      <ul className="roles-panel__list">
        {roles.map((role) => (
          <li key={role.id}>{role.name}</li>
        ))}
      </ul>
    );
  }
  return complete ? (
    <p className="roles-panel__empty">Todavía no hay roles.</p>
  ) : null;
}

function RoleCatalogActions({ state }: { state: CatalogState }) {
  return (
    <div className="roles-panel__catalog-actions">
      <button
        className="roles-panel__secondary"
        type="button"
        disabled={state.loading || state.loadingMore}
        onClick={() => state.refresh()}
      >
        Actualizar roles
      </button>
      {state.hasMore && (
        <button
          type="button"
          disabled={state.loading || state.loadingMore}
          onClick={() => state.loadMore()}
        >
          {state.loadingMore ? 'Cargando más roles…' : 'Cargar más roles'}
        </button>
      )}
    </div>
  );
}

function RoleCreation({
  state,
  field,
}: {
  state: CreationState;
  field: RefObject<HTMLInputElement | null>;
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
          <button type="button" onClick={() => state.reset()}>
            Crear otro rol
          </button>
        </div>
      )}
      <RoleCreateForm state={state} field={field} />
    </section>
  );
}

function RoleCreateForm({
  state,
  field,
}: {
  state: CreationState;
  field: RefObject<HTMLInputElement | null>;
}) {
  const disabled = state.busy || (state.uncertain && !state.acknowledged);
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
        readOnly={Boolean(state.created) || state.busy}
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
