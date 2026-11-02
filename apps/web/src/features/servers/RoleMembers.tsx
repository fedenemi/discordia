import {
  useAuthSession,
  type useNamedRoleMembers,
  type ServerRole,
} from '@discordia/shared';
import { RoleMessage } from './RoleMessage';
import { MessageAvatar } from '../messages/MessageAvatar';
import { RoleMemberPicker } from './RoleMemberPicker';

/** Render assignment identity as a name and avatar without displaying account IDs.
 * The lookup publishes names and statuses; only the signed-in profile has a
 * photo URL; other members use the existing avatar fallback without new reads.
 */
export function RoleMembers({
  state,
  roleName,
  disabled,
  ownAvatarUrl,
  role,
  assignmentDisabled = false,
}: {
  state: ReturnType<typeof useNamedRoleMembers>;
  roleName: string;
  disabled: boolean;
  ownAvatarUrl?: string | null;
  role?: ServerRole;
  assignmentDisabled?: boolean;
}) {
  const { session } = useAuthSession();
  return (
    <section
      className="roles-panel__members"
      role="region"
      aria-label={`Miembros de ${roleName}`}
      aria-busy={state.loading || state.loadingMore || state.namesLoading}
    >
      <h3>Miembros</h3>
      <RoleMemberFeedback state={state} />
      {state.members.length > 0 && (
        <ul className="roles-panel__member-list">
          {state.members.map((member) => (
            <RoleMemberRow
              key={member.membershipId}
              member={member}
              ownAvatarUrl={
                member.userId === session?.identity.userId
                  ? ownAvatarUrl
                  : undefined
              }
            />
          ))}
        </ul>
      )}
      <RoleMemberActions state={state} disabled={disabled} />
      {role && (
        <RoleMemberPicker
          role={role}
          disabled={disabled || assignmentDisabled}
        />
      )}
    </section>
  );
}

function RoleMemberFeedback({
  state,
}: {
  state: ReturnType<typeof useNamedRoleMembers>;
}) {
  return (
    <>
      {state.loading && (
        <RoleMessage message="Cargando miembros…" kind="status" />
      )}
      {state.stale && (
        <RoleMessage message="Miembros desactualizados." kind="status" />
      )}
      {state.error && <RoleMessage message={state.error.message} />}
      {state.namesLoading && (
        <RoleMessage message="Cargando nombres…" kind="status" />
      )}
      {state.namesError && <RoleMessage message={state.namesError} />}
      {state.loaded && state.members.length === 0 && !state.error && (
        <p className="roles-panel__empty">Sin miembros asignados.</p>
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
  if (!state.hasMore) return null;
  return (
    <div className="roles-panel__member-actions">
      {state.hasMore && (
        <button
          type="button"
          disabled={disabled || state.loading || state.loadingMore}
          onClick={() => state.loadMore()}
        >
          {state.loadingMore ? 'Cargando más miembros…' : 'Cargar más miembros'}
        </button>
      )}
    </div>
  );
}

function RoleMemberRow({
  member,
  ownAvatarUrl,
}: {
  member: ReturnType<typeof useNamedRoleMembers>['members'][number];
  ownAvatarUrl?: string | null;
}) {
  return (
    <li className="roles-panel__member-row">
      <MessageAvatar src={ownAvatarUrl} />
      <span className="roles-panel__member-name">
        {member.displayName ?? 'Nombre no disponible'}
        {member.customStatus && (
          <small className="member-custom-status">{member.customStatus}</small>
        )}
      </span>
    </li>
  );
}
