import type { useNamedRoleMembers } from '@discordia/shared';
import { RoleMessage } from './RoleMessage';

export function RoleMembers({
  state,
  roleName,
  disabled,
}: {
  state: ReturnType<typeof useNamedRoleMembers>;
  roleName: string;
  disabled: boolean;
}) {
  const busy = state.loading || state.loadingMore || state.namesLoading;
  return (
    <section
      className="roles-panel__members"
      role="region"
      aria-label="Miembros del rol"
      aria-busy={busy}
    >
      <h3>Miembros de {roleName}</h3>
      <RoleMemberFeedback state={state} />
      {state.members.length > 0 && (
        <ul className="roles-panel__member-list">
          {state.members.map((member) => (
            <li className="roles-panel__member-row" key={member.membershipId}>
              <span className="roles-panel__member-name">
                {member.displayName ?? 'Nombre no disponible'}
              </span>
              <span>ID de cuenta: {member.userId}</span>
            </li>
          ))}
        </ul>
      )}
      <RoleMemberActions state={state} disabled={disabled} />
    </section>
  );
}

function RoleMemberFeedback({
  state,
}: {
  state: ReturnType<typeof useNamedRoleMembers>;
}) {
  const listingStatus = state.loaded
    ? state.error?.code === 'invalid_cursor' || state.hasMore
      ? 'Lista parcial de miembros.'
      : 'Lista completa de miembros.'
    : undefined;
  return (
    <>
      {state.loading && (
        <RoleMessage message="Cargando miembros…" kind="status" />
      )}
      {listingStatus && <RoleMessage message={listingStatus} kind="status" />}
      {state.stale && (
        <RoleMessage message="Miembros desactualizados." kind="status" />
      )}
      {state.error && <RoleMessage message={state.error.message} />}
      {state.namesLoading && (
        <RoleMessage message="Cargando nombres…" kind="status" />
      )}
      {state.namesError && <RoleMessage message={state.namesError} />}
      {state.loaded && state.members.length === 0 && !state.error && (
        <p className="roles-panel__empty">
          Este rol no tiene miembros asignados
        </p>
      )}
    </>
  );
}

function RoleMemberActions({
  state,
  disabled,
}: {
  state: ReturnType<typeof useNamedRoleMembers>;
  disabled: boolean;
}) {
  return (
    <div className="roles-panel__member-actions">
      <button
        className="roles-panel__secondary"
        type="button"
        disabled={disabled || state.loading || state.loadingMore}
        onClick={() => state.refresh()}
      >
        Actualizar miembros
      </button>
      {state.hasMore && (
        <button
          type="button"
          disabled={disabled || state.loading || state.loadingMore}
          onClick={() => state.loadMore()}
        >
          {state.loadingMore ? 'Cargando más miembros…' : 'Cargar más miembros'}
        </button>
      )}
      {state.loaded && state.members.length > 0 && (
        <button
          className="roles-panel__secondary"
          type="button"
          disabled={disabled || state.namesLoading}
          onClick={() => void state.retryNames()}
        >
          Reintentar nombres
        </button>
      )}
    </div>
  );
}
