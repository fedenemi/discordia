import { createContext, useContext, useState, type ReactNode } from 'react';
import {
  useAuthSession,
  useMemberRoleAssignments,
  useMemberRoleNames,
  useRetainedRoleManagementMembers,
  useRoleManagementMembers,
  type MemberRolesAdapter,
  type ProfileNamesReader,
  type RolesAdapter,
  type ServerRole,
} from '@discordia/shared';
import { canChangeMemberRole } from './memberRolePresentation';
import { SearchableSelect } from '../../components/ui/SearchableSelect';
import { RoleMessage } from './RoleMessage';

type OwnerProps = {
  serverId: string;
  adapter: RolesAdapter & MemberRolesAdapter;
  reader: ProfileNamesReader;
  children: ReactNode;
};
type Model = ReturnType<typeof useRoleMemberAssignmentModel>;
const AssignmentContext = createContext<Model | null>(null);
export const useRoleMemberAssignment = () => useContext(AssignmentContext);

/** Retain assignment recovery outside expanded cards. A changed server, adapter,
 * name reader or logical login retires the roster and membership incarnation;
 * rotating the token within the same login preserves this owner.
 */
export function RoleMemberAssignmentScope(props: {
  serverId: string;
  adapter?: OwnerProps['adapter'];
  reader?: ProfileNamesReader;
  children: ReactNode;
}) {
  const { session } = useAuthSession();
  const sessionKey = `${session?.identity.userId ?? ''}:${session?.identity.sessionId ?? ''}`;
  const [owner, setOwner] = useState(() => ({
    ...props,
    sessionKey,
    version: 0,
  }));
  if (
    owner.serverId !== props.serverId ||
    owner.adapter !== props.adapter ||
    owner.reader !== props.reader ||
    owner.sessionKey !== sessionKey
  )
    setOwner({ ...props, sessionKey, version: owner.version + 1 });
  if (!props.adapter || !props.reader) return <>{props.children}</>;
  return (
    <AssignmentOwner
      key={owner.version}
      {...props}
      adapter={props.adapter}
      reader={props.reader}
    />
  );
}

function AssignmentOwner(props: OwnerProps) {
  const model = useRoleMemberAssignmentModel(props);
  return (
    <AssignmentContext.Provider value={model}>
      {props.children}
    </AssignmentContext.Provider>
  );
}

/** Existing shared hooks own authorized roster/name reads, incarnation retirement,
 * pair mutation locking and uncertain outcomes. The picker uses the member panel's
 * same fresh, complete assignment/name guard; a role UUID is supplied by its card.
 */
function useRoleMemberAssignmentModel({
  serverId,
  adapter,
  reader,
}: OwnerProps) {
  const roster = useRoleManagementMembers(serverId, adapter);
  const members = useRetainedRoleManagementMembers(roster);
  const names = useMemberRoleNames(serverId, members, reader, adapter);
  const [selected, select] = useState<string | null>(null);
  const membershipId =
    members.some((member) => member.membershipId === selected) &&
    names.names.get(selected ?? '')?.status === 'resolved'
      ? selected
      : null;
  const assignments = useMemberRoleAssignments(serverId, membershipId, adapter);
  const canChange = (role: ServerRole) =>
    canChangeMemberRole(
      assignments,
      membershipId,
      names.names.get(membershipId ?? ''),
      role,
    ) &&
    !roster.loading &&
    !roster.loadingMore &&
    !roster.stale &&
    !roster.error;
  return {
    roster,
    members,
    names,
    membershipId,
    assignments,
    canChange,
    select,
  };
}

type PickerProps = {
  role: ServerRole;
  disabled: boolean;
};

export function RoleMemberPicker({ role, disabled }: PickerProps) {
  const model = useRoleMemberAssignment();
  const [open, setOpen] = useState(false);
  if (!model) return null;
  const assigned = model.assignments.assignedRoleIds.includes(role.id);
  const blocked = disabled || model.assignments.busy;
  return (
    <div className="role-member-picker">
      <button
        type="button"
        className="roles-panel__secondary"
        aria-expanded={open}
        disabled={blocked}
        onClick={() => setOpen(!open)}
      >
        {open ? 'Cerrar selección' : 'Añadir miembro'}
      </button>
      {open && (
        <>
          <MemberChoices model={model} disabled={blocked} />
          <AssignmentFeedback model={model} />
          {assigned && model.assignments.complete && (
            <p className="roles-panel__hint">Ya tiene este rol.</p>
          )}
          <button
            type="button"
            className="servers-primary"
            disabled={blocked || assigned || !model.canChange(role)}
            onClick={() => {
              if (!blocked && !assigned && model.canChange(role))
                void model.assignments.assignRole(role.id);
            }}
          >
            {model.assignments.busy ? 'Añadiendo…' : 'Añadir'}
          </button>
        </>
      )}
    </div>
  );
}

function MemberChoices({
  model,
  disabled,
}: {
  model: Model;
  disabled: boolean;
}) {
  const items = model.members.flatMap((member) => {
    const name = model.names.names.get(member.membershipId);
    return name?.status === 'resolved'
      ? [{ id: member.membershipId, label: name.displayName }]
      : [];
  });
  return (
    <>
      <SearchableSelect
        items={items}
        selectedId={model.membershipId}
        onSelect={model.select}
        placeholder="Buscar miembro"
        label="Buscar miembro para añadir al rol"
        disabled={disabled || model.roster.loading}
        loading={model.names.loading || model.roster.loading}
        emptyMessage="Sin coincidencias en los miembros cargados."
      />
      <RosterFeedback model={model} disabled={disabled} />
    </>
  );
}

function RosterFeedback({
  model,
  disabled,
}: {
  model: Model;
  disabled: boolean;
}) {
  return (
    <>
      {(model.roster.loading || model.names.loading) && (
        <RoleMessage message="Cargando miembros…" kind="status" />
      )}
      {model.roster.error && (
        <>
          <RoleMessage message={model.roster.error.message} />
          <button
            type="button"
            disabled={disabled || model.roster.loading}
            onClick={() => void model.roster.refresh()}
          >
            Reintentar lista
          </button>
        </>
      )}
      {model.roster.hasMore && (
        <button
          type="button"
          disabled={disabled || model.roster.loadingMore}
          onClick={() => void model.roster.loadMore()}
        >
          {model.roster.loadingMore ? 'Cargando…' : 'Cargar más personas'}
        </button>
      )}
    </>
  );
}

function AssignmentFeedback({ model }: { model: Model }) {
  const state = model.assignments;
  const error = state.error ?? state.refreshError ?? state.mutationError;
  return (
    <>
      {state.loading && (
        <RoleMessage message="Consultando asignaciones…" kind="status" />
      )}
      {error && <RoleMessage message={error.message} />}
      {state.uncertain && (
        <RoleMessage
          message="El cambio puede haberse aplicado. Revisá las asignaciones antes de volver a añadir."
          kind="status"
        />
      )}
      {state.hasMore && (
        <button
          type="button"
          disabled={state.busy || state.loadingMore}
          onClick={() => void state.loadMore()}
        >
          Cargar más asignaciones
        </button>
      )}
      {(error || state.uncertain || state.stale) && model.membershipId && (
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
