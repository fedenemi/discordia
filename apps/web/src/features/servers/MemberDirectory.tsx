import { PublicProfileTrigger } from '../profile/ConnectedPublicProfile';
import { DirectMessageAction } from '../directMessages/DirectSession';
import { useId, useMemo, useRef, useState, type RefObject } from 'react';
import {
  useAuthSession,
  usePresence,
  type MemberPermissionPresentation,
  type PresenceStatus,
  type RolePermission,
  type ServerMemberRef,
} from '@discordia/shared';
import type { MemberRolesWorkspaceModel } from './MemberRolesPanel';
import { canChangeMemberRole } from './memberRolePresentation';
import { MessageAvatar } from '../messages/MessageAvatar';
import { PresenceIndicator } from './PresenceIndicator';
import { SearchableSelect } from '../../components/ui/SearchableSelect';
import { RoleMessage } from './RoleMessage';
import './member-directory.css';

type Model = MemberRolesWorkspaceModel;
type DirectoryProps = { model: Model; ownAvatarUrl?: string | null };
const searchName = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('es');

/** Search only loaded, authorized membership observations. Expanded content uses
 * the retained panel owner, so filtering or collapsing does not retire mutation
 * recovery. Selecting another incarnation still follows the existing shared hooks.
 */
export function MemberDirectory({ model, ownAvatarUrl }: DirectoryProps) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const { session } = useAuthSession();
  const matches = model.displayedMembers.filter((member) => {
    const name = model.names.names.get(member.membershipId);
    return (
      !query.trim() ||
      (name?.status === 'resolved' &&
        searchName(name.displayName).includes(searchName(query.trim())))
    );
  });
  const currentPage = Math.min(
    page,
    Math.max(0, Math.ceil(matches.length / 100) - 1),
  );
  const visible = matches.slice(currentPage * 100, (currentPage + 1) * 100);
  const userIds = useMemo(
    () => visible.map((member) => member.userId),
    [visible],
  );
  const presence = usePresence(userIds);
  return (
    <section className="member-directory" aria-label="Lista de miembros">
      <input
        type="search"
        className="member-directory-search"
        placeholder="Buscar miembro"
        aria-label="Buscar miembro"
        value={query}
        disabled={model.assignments.busy}
        onChange={(event) => {
          setQuery(event.currentTarget.value);
          setPage(0);
        }}
      />
      <DirectoryFeedback model={model} empty={!matches.length} />
      <ul className="roles-panel__list roles-panel__accordion member-directory-list">
        {visible.map((member) => (
          <MemberCard
            key={member.membershipId}
            model={model}
            member={member}
            presenceStatus={presence.statuses.get(member.userId)}
            avatar={
              member.userId === session?.identity.userId
                ? ownAvatarUrl
                : undefined
            }
          />
        ))}
      </ul>
      {matches.length > 100 && (
        <div>
          <button
            type="button"
            disabled={currentPage === 0}
            onClick={() => setPage(currentPage - 1)}
          >
            Miembros anteriores
          </button>
          <span>
            {' '}
            Página {currentPage + 1} de {Math.ceil(matches.length / 100)}{' '}
          </span>
          <button
            type="button"
            disabled={(currentPage + 1) * 100 >= matches.length}
            onClick={() => setPage(currentPage + 1)}
          >
            Miembros siguientes
          </button>
        </div>
      )}
      {model.roster.hasMore && (
        <button
          type="button"
          disabled={model.assignments.busy || model.roster.loadingMore}
          onClick={() => void model.roster.loadMore()}
        >
          {model.roster.loadingMore ? 'Cargando…' : 'Cargar más miembros'}
        </button>
      )}
    </section>
  );
}

function DirectoryFeedback({ model, empty }: { model: Model; empty: boolean }) {
  return (
    <>
      {(model.roster.loading || model.names.loading) && (
        <RoleMessage message="Cargando miembros…" kind="status" />
      )}
      {model.roster.stale && (
        <RoleMessage
          message="La lista de miembros está desactualizada."
          kind="status"
        />
      )}
      {model.roster.error && (
        <>
          <RoleMessage message={model.roster.error.message} />
          <button
            type="button"
            disabled={model.assignments.busy || model.roster.loading}
            onClick={() => void model.roster.refresh()}
          >
            Reintentar lista
          </button>
        </>
      )}
      {empty &&
        model.roster.loaded &&
        !model.names.loading &&
        !model.roster.loading &&
        !model.roster.error && (
          <RoleMessage
            message="Sin coincidencias en los miembros cargados."
            kind="status"
          />
        )}
    </>
  );
}

function MemberCard({
  model,
  member,
  avatar,
  presenceStatus,
}: {
  model: Model;
  member: ServerMemberRef;
  avatar?: string | null;
  presenceStatus?: PresenceStatus;
}) {
  const name = model.names.names.get(member.membershipId);
  const expanded = model.selectedMembershipId === member.membershipId;
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <li className="roles-panel__role-row">
      <MemberCardHeading
        model={model}
        member={member}
        avatar={avatar}
        presenceStatus={presenceStatus}
        trigger={trigger}
        expanded={expanded}
        panelId={panelId}
      />
      <PublicProfileTrigger
        userId={member.userId}
        label={`Ver perfil de ${name?.status === 'resolved' ? name.displayName : 'miembro'}`}
      >
        Ver perfil
      </PublicProfileTrigger>
      <DirectMessageAction
        recipient={{
          userId: member.userId,
          name:
            name?.status === 'resolved'
              ? name.displayName
              : 'Nombre no disponible',
          avatarUrl: avatar,
        }}
      />
      {(name?.status === 'failed' || name?.status === 'missing') && (
        <button
          className="member-directory-retry"
          type="button"
          disabled={model.assignments.busy || model.names.loading}
          onClick={() => void model.names.retry(member.membershipId)}
        >
          Reintentar nombre
        </button>
      )}
      {expanded && (
        <div
          id={panelId}
          className="roles-panel__role-content member-directory-content"
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || event.defaultPrevented) return;
            event.preventDefault();
            event.stopPropagation();
            if (model.assignments.busy) return;
            model.clearMember();
            trigger.current?.focus();
          }}
        >
          <MemberRoleDetails model={model} />
          <EffectivePermissions state={model.assignments} />
        </div>
      )}
    </li>
  );
}

type CardHeadingProps = {
  model: Model;
  member: ServerMemberRef;
  avatar?: string | null;
  presenceStatus?: PresenceStatus;
  trigger: RefObject<HTMLButtonElement | null>;
  expanded: boolean;
  panelId: string;
};
function MemberCardHeading(props: CardHeadingProps) {
  const { model, member, expanded } = props;
  const name = model.names.names.get(member.membershipId);
  const displayName =
    name?.status === 'resolved'
      ? name.displayName
      : name?.status === 'loading'
        ? 'Cargando nombre…'
        : 'Nombre no disponible';
  return (
    <button
      ref={props.trigger}
      type="button"
      className="roles-panel__role-toggle"
      aria-label={displayName}
      title={displayName}
      aria-expanded={expanded}
      aria-controls={expanded ? props.panelId : undefined}
      disabled={model.assignments.busy || name?.status !== 'resolved'}
      onClick={() =>
        expanded ? model.clearMember() : model.selectMember(member.membershipId)
      }
    >
      <span className="roles-panel__role-copy">
        <MessageAvatar src={props.avatar} />
        <span className="roles-panel__role-name">
          <span className="member-name-row">
            {displayName}
            <PresenceIndicator status={props.presenceStatus} />
          </span>
          {name?.status === 'resolved' && name.customStatus && (
            <small className="member-custom-status">{name.customStatus}</small>
          )}
        </span>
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

/** Move focus here before disabling a mutation button: removal can delete that
 * button entirely. This stable region survives success, rejection and recovery.
 * There is no delayed focus callback to steal focus after navigation or logout.
 * Unlike a modal, the inline directory keeps ordinary Tab navigation available.
 */
function MemberRoleDetails({ model }: { model: Model }) {
  return (
    <section
      className="member-directory-roles"
      aria-label="Roles del miembro"
      tabIndex={-1}
    >
      <h4>Roles</h4>
      <AssignmentReadFeedback model={model} />
      <ul className="member-directory-assigned">
        {model.assignments.assignedRoleIds.map((id) => (
          <AssignedRole key={id} model={model} id={id} />
        ))}
      </ul>
      {model.assignments.loaded &&
        model.assignments.complete &&
        !model.assignments.assignedRoleIds.length && (
          <p className="roles-panel__hint">Sin roles asignados.</p>
        )}
      <AddMemberRole model={model} />
      {model.catalog.error && (
        <RoleMessage message={model.catalog.error.message} />
      )}
      {model.catalog.hasMore && (
        <button
          type="button"
          disabled={model.assignments.busy || model.catalog.loadingMore}
          onClick={() => void model.catalog.loadMore()}
        >
          Cargar más roles
        </button>
      )}
    </section>
  );
}

function canEdit(model: Model, role: Model['selectedRole']) {
  return (
    canChangeMemberRole(
      model.assignments,
      model.selectedMembershipId,
      model.selectedName,
      role,
    ) &&
    !model.catalog.loading &&
    !model.catalog.loadingMore &&
    !model.roster.stale &&
    !model.roster.error &&
    !model.roster.loading &&
    !model.roster.loadingMore
  );
}

function AssignedRole({ model, id }: { model: Model; id: string }) {
  const role = model.catalog.roles.find((item) => item.id === id);
  return (
    <li>
      <span>{role?.name ?? 'Rol sin cargar'}</span>
      <button
        type="button"
        className="roles-panel__secondary"
        aria-label={`Quitar rol ${role?.name ?? 'sin cargar'}`}
        disabled={!canEdit(model, role)}
        onClick={(event) => {
          if (!canEdit(model, role)) return;
          event.currentTarget.closest('section')?.focus();
          void model.assignments.removeRole(id);
        }}
      >
        Quitar
      </button>
    </li>
  );
}

function AddMemberRole({ model }: { model: Model }) {
  const roles = model.catalog.roles.filter(
    (role) => !model.assignments.assignedRoleIds.includes(role.id),
  );
  const candidate = roles.find((role) => role.id === model.selectedRoleId);
  return (
    <div className="member-directory-add-role">
      <SearchableSelect
        items={roles.map((role) => ({ id: role.id, label: role.name }))}
        selectedId={candidate?.id ?? null}
        onSelect={model.selectRole}
        placeholder="Buscar rol"
        label="Buscar rol para añadir al miembro"
        disabled={model.assignments.busy || model.catalog.loading}
        loading={model.catalog.loading}
        emptyMessage="Sin coincidencias en los roles cargados."
      />
      <button
        type="button"
        className="servers-primary"
        disabled={!canEdit(model, candidate)}
        onClick={(event) => {
          if (!candidate || !canEdit(model, candidate)) return;
          event.currentTarget.closest('section')?.focus();
          void model.assignments.assignRole(candidate.id);
        }}
      >
        {model.assignments.busy ? 'Guardando…' : 'Añadir rol'}
      </button>
    </div>
  );
}

function AssignmentReadFeedback({ model }: { model: Model }) {
  const state = model.assignments;
  const error = state.error ?? state.refreshError ?? state.mutationError;
  return (
    <>
      {state.loading && (
        <RoleMessage message="Cargando asignaciones…" kind="status" />
      )}
      {state.stale && (
        <RoleMessage
          message="Las asignaciones necesitan actualizarse."
          kind="status"
        />
      )}
      {state.uncertain && (
        <RoleMessage
          message="El cambio puede haberse aplicado. Revisá las asignaciones antes de intentarlo de nuevo."
          kind="status"
        />
      )}
      {error && <RoleMessage message={error.message} />}
      {state.hasMore && (
        <button
          type="button"
          disabled={state.busy || state.loadingMore}
          onClick={() => void state.loadMore()}
        >
          Cargar más asignaciones
        </button>
      )}
      {(error || state.stale || state.uncertain) && (
        <button
          type="button"
          disabled={state.busy || state.loading}
          onClick={() => void state.refresh()}
        >
          Revisar asignaciones
        </button>
      )}
    </>
  );
}

const permissionLabels: Record<RolePermission, string> = {
  administrator: 'Administración',
  ban_members: 'Banear miembros',
  connect_voice: 'Conectar a voz',
  create_invites: 'Crear invitaciones',
  manage_channels: 'Administrar canales',
  manage_emojis: 'Gestionar emojis',
  add_reactions: 'Reaccionar a mensajes',
  manage_messages: 'Administrar mensajes',
  manage_roles: 'Administrar roles',
  mention_everyone: 'Mencionar roles y a todos',
  send_messages: 'Enviar mensajes',
  speak: 'Hablar en voz',
  view_channels: 'Ver canales',
};

/** Display Servers' evaluated eligibility and restrictions directly. Role grants
 * are separate observations and are never combined locally to infer access.
 */
function EffectivePermissions({ state }: { state: Model['assignments'] }) {
  const presentation = state.permissionPresentation;
  return (
    <section
      className="member-directory-permissions"
      aria-label="Permisos efectivos"
    >
      <h4>Permisos efectivos</h4>
      {presentation ? (
        <>
          {state.stale && (
            <RoleMessage message="Permisos desactualizados." kind="status" />
          )}
          <div className="member-directory-badges">
            {presentation.isOwner && <span>Propietario</span>}
            {presentation.isAdministrator && <span>Administrador</span>}
          </div>
          <PermissionEligibility presentation={presentation} />
          <details>
            <summary>Concesiones explícitas</summary>
            {presentation.explicitGrants.length ? (
              <ul>
                {presentation.explicitGrants.map((permission) => (
                  <li key={permission}>{permissionLabels[permission]}</li>
                ))}
              </ul>
            ) : (
              <p>Ninguna.</p>
            )}
          </details>
          {presentation.muteExpiresAt && (
            <p className="roles-panel__hint">
              Silencio hasta{' '}
              {new Date(presentation.muteExpiresAt).toLocaleString('es-AR')}.
            </p>
          )}
        </>
      ) : (
        <RoleMessage
          message={
            state.loading
              ? 'Cargando permisos…'
              : 'Los permisos aún no están disponibles.'
          }
          kind="status"
        />
      )}
    </section>
  );
}

function PermissionEligibility({
  presentation,
}: {
  presentation: MemberPermissionPresentation;
}) {
  return (
    <ul className="member-directory-eligibility">
      {Object.entries(presentation.eligibility).map(([key, eligible]) => (
        <li key={key}>
          <span>{permissionLabels[key as RolePermission]}</span>
          <span
            className="member-directory-permission-state"
            data-enabled={eligible}
          >
            {eligible ? 'Habilitado' : 'No habilitado'}
          </span>
          {presentation.restrictedPermissions.includes(
            key as 'send_messages' | 'speak',
          ) && <small>Restringido por silencio</small>}
        </li>
      ))}
    </ul>
  );
}
