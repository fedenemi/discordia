import {
  useActionToastResult,
  useDefaultRole,
  type RolesAdapter,
  type ServerRole,
} from '@discordia/shared';
import type React from 'react';

import './default-role-panel.css';

type Props = Readonly<{ serverId: string; adapter: RolesAdapter }>;
type RoleSetting = ReturnType<typeof useDefaultRole>;

/** One explicit click selects the captured role and submits through the existing
 * synchronous hook lock. Only loaded candidates can be sent; default markers
 * come from the hook's follow-up reads, and uncertain writes require a reload.
 */
export function DefaultRoleOption({
  state,
  role,
  disabled,
}: {
  state: RoleSetting;
  role: ServerRole;
  disabled: boolean;
}) {
  const available = state.roles.some((candidate) => candidate.id === role.id);
  const selected = state.selectedRoleId === role.id;
  const blocked =
    disabled ||
    state.busy ||
    state.loading ||
    state.loadingMore ||
    state.uncertain ||
    Boolean(state.catalogError || state.refreshError) ||
    !available;
  if (role.isDefault) return null;
  return (
    <div className="roles-panel__default-option">
      <button
        type="button"
        className="roles-panel__secondary"
        disabled={blocked}
        title={
          available
            ? 'Asignar este rol a nuevos miembros'
            : 'Cargá las páginas restantes del catálogo para usar este rol'
        }
        onClick={() => {
          if (blocked) return;
          state.setSelectedRoleId(role.id);
          void state.submit();
        }}
      >
        {state.busy && selected
          ? 'Guardando…'
          : 'Establecer como predeterminado'}
      </button>
      {selected && <DefaultRoleOptionFeedback state={state} />}
    </div>
  );
}

function DefaultRoleOptionFeedback({ state }: { state: RoleSetting }) {
  return (
    <>
      {state.selectionError && (
        <p className="roles-panel__error" role="alert">
          {state.selectionError}
        </p>
      )}
      {state.error && (
        <p className="roles-panel__error" role="alert">
          {state.error.message}
        </p>
      )}
      {state.uncertain && (
        <p className="roles-panel__status" role="status">
          El cambio puede haberse aplicado. Recargá la página antes de
          intentarlo de nuevo.
        </p>
      )}
    </>
  );
}

function roleLabel(role: ServerRole): string {
  return role.name + ' (posición ' + role.hierarchyPosition + ')';
}

function RoleCatalogStatus({
  state,
}: {
  state: RoleSetting;
}): React.JSX.Element {
  return (
    <>
      {state.loading && <p role="status">Cargando roles…</p>}
      {state.loaded && state.roles.length === 0 && (
        <p role="status">No hay roles en las páginas cargadas.</p>
      )}
      {/* Loaded pages are bounded, independent reads. Without one marker,
          the UI cannot conclude that no role is default. */}
      {state.loaded && state.defaultStatus === 'unresolved' && (
        <p role="status">
          No se pudo establecer el rol predeterminado actual con las páginas
          cargadas. Puede aparecer en otra página.
        </p>
      )}
    </>
  );
}

function RoleDefaultStatus({
  state,
}: {
  state: RoleSetting;
}): React.JSX.Element {
  useActionToastResult(
    state.selectedDefault,
    state.selectedDefault
      ? `Cambio confirmado: ${roleLabel(state.selectedDefault)}.`
      : '',
  );
  return (
    <>
      {state.defaultStatus === 'confirmed' && state.defaultRole ? (
        <p role="status">
          Rol predeterminado actual: {roleLabel(state.defaultRole)}.
        </p>
      ) : null}
      {/* The PUT response acknowledges the selection. Only its follow-up
          catalog read can identify the marker shown as current. */}
    </>
  );
}

function RoleUncertaintyStatus({
  state,
}: {
  state: RoleSetting;
}): React.JSX.Element | null {
  if (!state.uncertain) return null;
  return (
    <p>
      El cambio puede haberse aplicado. Actualizá los roles para reconciliarlo;
      el guardado queda bloqueado hasta confirmar una lectura.
    </p>
  );
}

function RoleErrorFeedback({
  state,
}: {
  state: RoleSetting;
}): React.JSX.Element {
  return (
    <>
      {state.catalogError ? (
        <p className="default-role-panel__error" role="alert">
          {state.catalogError.message}
        </p>
      ) : null}
      {state.selectionError ? (
        <p className="default-role-panel__error" role="alert">
          {state.selectionError}
        </p>
      ) : null}
      {state.error ? (
        <p className="default-role-panel__error" role="alert">
          {state.error.message}
        </p>
      ) : null}
      {state.refreshError ? (
        <p className="default-role-panel__error" role="alert">
          {state.refreshError.message}
        </p>
      ) : null}
    </>
  );
}

function RoleFeedback({ state }: { state: RoleSetting }): React.JSX.Element {
  return (
    <div className="default-role-panel__feedback">
      <RoleCatalogStatus state={state} />
      <RoleDefaultStatus state={state} />
      <RoleUncertaintyStatus state={state} />
      <RoleErrorFeedback state={state} />
    </div>
  );
}

function RolePicker({ state }: { state: RoleSetting }): React.JSX.Element {
  return (
    <label className="default-role-panel__field">
      <span>Rol para futuros ingresos</span>
      <select
        value={state.selectedRoleId ?? ''}
        disabled={state.busy}
        onChange={(event) =>
          state.setSelectedRoleId(event.currentTarget.value || null)
        }
      >
        <option value="">Elegí un rol</option>
        {state.roles.map((role) => (
          <option key={role.id} value={role.id}>
            {roleLabel(role)}
          </option>
        ))}
      </select>
    </label>
  );
}

function RoleActions({ state }: { state: RoleSetting }): React.JSX.Element {
  const hasCandidate = state.roles.some(
    (role) => role.id === state.selectedRoleId,
  );
  const reading = state.loading || state.loadingMore;
  // Explicit recovery retries only a catalog read; it never resends the PUT.
  const cannotSave =
    !hasCandidate ||
    state.busy ||
    state.uncertain ||
    reading ||
    Boolean(state.catalogError || state.refreshError);
  return (
    <div className="default-role-panel__actions">
      <button
        className="servers-primary"
        type="button"
        disabled={cannotSave}
        onClick={() => void state.submit()}
      >
        Guardar rol predeterminado
      </button>
      {(state.catalogError ||
        state.refreshError ||
        state.error ||
        state.uncertain) && (
        <button
          type="button"
          disabled={reading || state.busy}
          onClick={() => void state.refresh()}
        >
          Reintentar roles
        </button>
      )}
      {state.hasMore && (
        <button
          type="button"
          disabled={reading || state.busy}
          onClick={() => void state.loadMore()}
        >
          Cargar más roles
        </button>
      )}
      {state.busy && <span role="status">Guardando selección…</span>}
    </div>
  );
}

export function DefaultRolePanel({
  serverId,
  adapter,
}: Props): React.JSX.Element {
  const state = useDefaultRole(serverId, adapter);
  const headingId = 'default-role-panel-title-' + serverId;
  return (
    <section className="default-role-panel" aria-labelledby={headingId}>
      <h2 id={headingId}>Rol predeterminado</h2>
      <p>
        El rol elegido aplica a futuros ingresos y no reasigna ni cambia los
        miembros existentes.
      </p>
      <p>
        El catálogo muestra las últimas lecturas; cada página puede reflejar
        cambios ocurridos entre consultas.
      </p>
      <RoleFeedback state={state} />
      <RolePicker state={state} />
      <RoleActions state={state} />
    </section>
  );
}
