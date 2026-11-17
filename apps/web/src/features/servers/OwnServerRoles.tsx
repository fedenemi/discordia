import {
  useOwnServerRoles,
  type MembershipAdapter,
  type MemberRolesAdapter,
  type RolesAdapter,
} from '@discordia/shared';

export function OwnServerRoles({
  serverId,
  membership,
  adapter,
}: {
  serverId: string;
  membership: MembershipAdapter;
  adapter: RolesAdapter & MemberRolesAdapter;
}) {
  const state = useOwnServerRoles(serverId, membership, adapter);
  return (
    <section aria-label="Tus roles en este servidor">
      <h2>Tus roles</h2>
      {state.isOwner && <p>Propietario del servidor</p>}
      {state.loading && <p role="status">Consultando tus roles…</p>}
      {state.error && <p role="alert">{state.error}</p>}
      {state.complete &&
        (state.roles.length ? (
          <ul>
            {state.roles.map((role) => (
              <li key={role.id}>{role.name}</li>
            ))}
          </ul>
        ) : (
          <p>No tenés roles asignados.</p>
        ))}
      {Boolean(state.error) && (
        <button type="button" onClick={state.retry} disabled={state.loading}>
          Reintentar mis roles
        </button>
      )}
    </section>
  );
}
