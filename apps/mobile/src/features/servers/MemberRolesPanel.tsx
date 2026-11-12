import { PublicProfileTrigger } from '../profile/ConnectedPublicProfile';
import { ActivityTextInput as TextInput } from '../../components/ui/ActivityTextInput';
import { DirectMessageAction } from '../directMessages/DirectSession';
import {
  useActionToastResult,
  getActiveSession,
  subscribeToSession,
  useMemberRoleAssignments,
  useMemberRoleNames,
  usePresence,
  useRetainedRoleManagementMembers,
  useRoleCatalog,
  useRoleManagementMembers,
  type MemberPermissionPresentation,
  type MemberRoleName,
  type MemberRolesAdapter,
  type PresenceStatus,
  type ProfileNamesReader,
  type RolePermission,
  type RolesAdapter,
  type ServerRole,
} from '@discordia/shared';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Text, View } from 'react-native';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { PresenceBadge } from './PresenceBadge';

import { ServerButton } from './ServerControls';
import {
  admin,
  AdminIconButton,
  AdminSearchSelect,
  MemberAvatar,
} from './AdministrationUI';
import { rolesPanelStyles as styles } from './rolesPanel.styles';

export type MemberRolesPanelProps = Readonly<{
  serverId: string;
  adapter: RolesAdapter & MemberRolesAdapter;
  profileNamesReader: ProfileNamesReader;
  onClose: () => void;
}>;
type AssignmentState = ReturnType<typeof useMemberRoleAssignments>;
const sessionKey = () => {
  const identity = getActiveSession()?.identity;
  return identity ? `${identity.userId}:${identity.sessionId}` : null;
};

/** Retire data only on server, adapter, reader or logical-login replacement.
 * Accordion changes leave the assignment owner mounted, including uncertainty.
 */
export function MemberRolesPanel(props: MemberRolesPanelProps): ReactElement {
  const identity = useSyncExternalStore(subscribeToSession, sessionKey, () => null);
  const [owner, setOwner] = useState(() => ({ ...props, identity, version: 0 }));
  if (
    owner.serverId !== props.serverId ||
    owner.adapter !== props.adapter ||
    owner.profileNamesReader !== props.profileNamesReader ||
    owner.identity !== identity
  )
    setOwner({ ...props, identity, version: owner.version + 1 });
  return <MemberRolesWorkspace key={owner.version} {...props} />;
}

function useMemberWorkspace(props: MemberRolesPanelProps) {
  const [query, setQuery] = useState('');
  const [selected, select] = useState<string | null>(null);
  const catalog = useRoleCatalog(props.serverId, props.adapter);
  const roster = useRoleManagementMembers(props.serverId, props.adapter);
  const members = useRetainedRoleManagementMembers(roster);
  const names = useMemberRoleNames(
    props.serverId,
    members,
    props.profileNamesReader,
    props.adapter,
  );
  const membership = members.some(member => member.membershipId === selected)
    ? selected
    : null;
  const assignments = useMemberRoleAssignments(props.serverId, membership, props.adapter);
  const locked = assignments.busy || assignments.uncertain;
  const matches = members.filter(member =>
    memberDisplayName(names.names.get(member.membershipId))
      .toLocaleLowerCase('es')
      .includes(query.toLocaleLowerCase('es')),
  );
  return {
    query,
    setQuery,
    catalog,
    roster,
    members,
    names,
    membership,
    assignments,
    locked,
    matches,
    select,
  };
}

type MemberModel = ReturnType<typeof useMemberWorkspace>;
type Member = MemberModel['members'][number];
function MemberRolesWorkspace(props: MemberRolesPanelProps): ReactElement {
  const model = useMemberWorkspace(props);
  const { query, setQuery, roster, locked, matches } = model;
  const [page, setPage] = useState(0);
  const currentPage = Math.min(page, Math.max(0, Math.ceil(matches.length / 100) - 1));
  const visible = matches.slice(currentPage * 100, (currentPage + 1) * 100);
  const userIds = useMemo(() => visible.map(member => member.userId), [visible]);
  const presence = usePresence(userIds);
  return (
    <View style={admin.workspace}>
      <TextInput
        accessibilityLabel="Buscar miembros"
        placeholder="Buscar miembros"
        placeholderTextColor="#A6A6B8"
        value={query}
        onChangeText={value => {
          setQuery(value);
          setPage(0);
        }}
        style={admin.input}
        editable={!locked}
      />
      {roster.loading && <PanelStatus>Cargando miembros…</PanelStatus>}
      {roster.error && <PanelError>{roster.error.message}</PanelError>}
      {visible.map(member => (
        <MemberCard
          key={member.membershipId}
          model={model}
          member={member}
          presenceStatus={presence.statuses.get(member.userId)}
        />
      ))}
      {roster.loaded && !matches.length && (
        <Text style={admin.muted}>
          No hay miembros que coincidan en la lista cargada.
        </Text>
      )}
      {matches.length > 100 && (
        <View>
          <ServerButton
            title="Miembros anteriores"
            disabled={currentPage === 0}
            onPress={() => setPage(currentPage - 1)}
          />
          <Text>
            Página {currentPage + 1} de {Math.ceil(matches.length / 100)}
          </Text>
          <ServerButton
            title="Miembros siguientes"
            disabled={(currentPage + 1) * 100 >= matches.length}
            onPress={() => setPage(currentPage + 1)}
          />
        </View>
      )}
      {roster.hasMore && (
        <ServerButton
          title="Cargar más miembros"
          disabled={roster.loading || roster.loadingMore || locked}
          onPress={() => void roster.loadMore()}
        />
      )}
      {(roster.error || roster.stale) && (
        <ServerButton
          title="Reintentar miembros"
          disabled={locked || roster.loading}
          onPress={() => void roster.refresh()}
        />
      )}
    </View>
  );
}

function MemberCard({
  model,
  member,
  presenceStatus,
}: {
  model: MemberModel;
  member: Member;
  presenceStatus?: PresenceStatus;
}) {
  const { names, membership, locked, select } = model;
  const name = names.names.get(member.membershipId);
  const display = memberDisplayName(name);
  const expanded = membership === member.membershipId;
  return (
    <View style={admin.card}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${display}${name?.status === 'resolved' && name.customStatus ? `, ${name.customStatus}` : ''}`}
        accessibilityState={{ expanded, disabled: locked }}
        disabled={locked}
        onPress={() => select(expanded ? null : member.membershipId)}
        style={[admin.row, { minHeight: 48 }]}>
        <MemberAvatar name={display} />
        <View style={admin.grow}>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
            }}>
            <Text style={admin.body}>{display}</Text>
            <PresenceBadge status={presenceStatus} />
          </View>
          {name?.status === 'resolved' && name.customStatus ? (
            <Text style={admin.muted}>{name.customStatus}</Text>
          ) : null}
        </View>
        <Text style={admin.muted}>{expanded ? '⌃' : '⌄'}</Text>
      </Pressable>
      <PublicProfileTrigger userId={member.userId} label={`Ver perfil de ${display}`}>
        Ver perfil
      </PublicProfileTrigger>
      <DirectMessageAction recipient={{ userId: member.userId, name: display }} />
      {expanded && <MemberDetails model={model} member={member} name={name} />}
    </View>
  );
}

function MemberDetails({
  model,
  member,
  name,
}: {
  model: MemberModel;
  member: Member;
  name?: MemberRoleName;
}) {
  const { assignments, catalog, names, locked } = model;
  return (
    <View style={admin.divider}>
      <MemberAssignments
        state={assignments}
        roles={catalog.roles}
        resolved={name?.status === 'resolved'}
        catalogLoading={catalog.loading}
      />
      {catalog.error && <PanelError>{catalog.error.message}</PanelError>}
      {catalog.hasMore && (
        <ServerButton
          title="Cargar más roles"
          disabled={catalog.loadingMore || locked}
          onPress={() => void catalog.loadMore()}
        />
      )}
      <PermissionSection presentation={assignments.permissionPresentation} />
      {(name?.status === 'missing' || name?.status === 'failed') && (
        <ServerButton
          title="Reintentar nombre"
          onPress={() => void names.retry(member.membershipId)}
        />
      )}
    </View>
  );
}

function canChange(state: AssignmentState, resolved: boolean): boolean {
  return (
    resolved &&
    state.loaded &&
    state.complete &&
    !state.stale &&
    !state.busy &&
    !state.uncertain &&
    !state.error &&
    !state.refreshError
  );
}

function MemberAssignments({
  state,
  roles,
  resolved,
  catalogLoading,
}: {
  state: AssignmentState;
  roles: readonly ServerRole[];
  resolved: boolean;
  catalogLoading: boolean;
}) {
  const enabled = canChange(state, resolved) && !catalogLoading;
  return (
    <View style={admin.workspace}>
      <Text accessibilityRole="header" style={admin.title}>
        Roles
      </Text>
      {state.loading && <PanelStatus>Cargando roles asignados…</PanelStatus>}
      {state.assignedRoleIds.map(id => (
        <View key={id} style={admin.row}>
          <Text style={[admin.body, admin.grow]}>
            {roles.find(role => role.id === id)?.name ?? 'Rol no disponible'}
          </Text>
          <AdminIconButton
            icon="close"
            label={`Quitar rol ${roles.find(role => role.id === id)?.name ?? ''}`}
            disabled={!enabled}
            onPress={() => void state.removeRole(id)}
          />
        </View>
      ))}
      {state.complete && !state.assignedRoleIds.length && (
        <Text style={admin.muted}>Sin roles asignados.</Text>
      )}
      <AdminSearchSelect
        label="Elegí un rol"
        disabled={!enabled}
        options={roles
          .filter(role => !state.assignedRoleIds.includes(role.id))
          .map(role => ({ id: role.id, label: role.name }))}
        onSelect={id => {
          if (enabled) void state.assignRole(id);
        }}
      />
      <AssignmentFeedback state={state} />
      {state.hasMore && (
        <ServerButton
          title="Cargar más asignaciones"
          disabled={state.loadingMore || state.busy}
          onPress={() => void state.loadMore()}
        />
      )}
      {(state.error || state.refreshError || state.uncertain || state.stale) && (
        <ServerButton
          title="Revisar asignaciones"
          disabled={state.busy || state.loading}
          onPress={() => void state.refresh()}
        />
      )}
    </View>
  );
}

/** One owner serves role-member picking, even when another role is expanded.
 * Switching is fenced during dispatched or uncertain assignment commands.
 */
export function useRoleMemberPicker(
  serverId: string,
  adapter: RolesAdapter & MemberRolesAdapter,
  reader: ProfileNamesReader,
) {
  const roster = useRoleManagementMembers(serverId, adapter);
  const members = useRetainedRoleManagementMembers(roster);
  const names = useMemberRoleNames(serverId, members, reader, adapter);
  const [selected, select] = useState<string | null>(null);
  const membership = members.some(member => member.membershipId === selected)
    ? selected
    : null;
  const assignments = useMemberRoleAssignments(serverId, membership, adapter);
  const name = membership ? names.names.get(membership) : undefined;
  return {
    roster,
    members,
    names,
    assignments,
    select,
    membership,
    locked: assignments.busy || assignments.uncertain,
    canAssign: canChange(assignments, name?.status === 'resolved') && !roster.stale,
  };
}

export function RoleMemberPicker({
  model,
  role,
  disabled,
  changed,
}: {
  model: ReturnType<typeof useRoleMemberPicker>;
  role: ServerRole;
  disabled: boolean;
  changed: () => void;
}) {
  const state = model.assignments;
  const result = state.lastMutation;
  const handled = useRef<typeof result>(undefined);
  useEffect(() => {
    if (
      !result ||
      result === handled.current ||
      !result.assigned ||
      result.roleId !== role.id
    )
      return;
    handled.current = result;
    changed();
  }, [result, role.id, changed]);
  return (
    <View style={admin.workspace}>
      <AdminSearchSelect
        label="Elegí un miembro"
        people
        disabled={disabled || model.locked}
        options={model.members.flatMap(member => {
          const name = model.names.names.get(member.membershipId);
          return name?.status === 'resolved'
            ? [{ id: member.membershipId, label: name.displayName }]
            : [];
        })}
        onSelect={model.select}
      />
      {model.membership && (
        <>
          <Text style={admin.body}>
            {memberDisplayName(model.names.names.get(model.membership))}
          </Text>
          <ServerButton
            title={
              state.assignedRoleIds.includes(role.id) ? 'Rol asignado' : 'Agregar al rol'
            }
            primary
            disabled={
              disabled || !model.canAssign || state.assignedRoleIds.includes(role.id)
            }
            onPress={() => void state.assignRole(role.id)}
          />
        </>
      )}
      <AssignmentFeedback state={state} />
      {model.roster.loading && <PanelStatus>Cargando miembros…</PanelStatus>}
      {model.roster.error && <PanelError>{model.roster.error.message}</PanelError>}
      {model.roster.hasMore && (
        <ServerButton
          title="Cargar más miembros"
          disabled={model.locked || model.roster.loadingMore}
          onPress={() => void model.roster.loadMore()}
        />
      )}
      {(state.uncertain || state.stale || state.error || state.refreshError) && (
        <ServerButton
          title="Revisar asignaciones"
          disabled={state.busy}
          onPress={() => void state.refresh()}
        />
      )}
    </View>
  );
}

function memberDisplayName(name?: MemberRoleName): string {
  return name?.status === 'resolved'
    ? name.displayName
    : name?.status === 'loading'
      ? 'Cargando nombre…'
      : 'Nombre no disponible';
}

function AssignmentFeedback({ state }: { state: AssignmentState }) {
  useActionToastResult(
    state.lastMutation,
    state.lastMutation?.assigned
      ? 'Cambio confirmado: asignación de rol.'
      : 'Cambio confirmado: retiro de rol.',
  );
  return (
    <>
      {state.uncertain && (
        <PanelStatus>
          El cambio pudo haberse guardado. Revisá las asignaciones antes de continuar.
        </PanelStatus>
      )}
      {state.error && <PanelError>{state.error.message}</PanelError>}
      {state.mutationError && <PanelError>{state.mutationError.message}</PanelError>}
      {state.refreshError && <PanelError>{state.refreshError.message}</PanelError>}
    </>
  );
}

function PanelStatus({ children }: { children: ReactNode }) {
  return (
    <Text accessibilityLiveRegion="polite" style={admin.muted}>
      {children}
    </Text>
  );
}
function PanelError({ children }: { children: ReactNode }) {
  return (
    <Text accessibilityRole="alert" style={admin.error}>
      {children}
    </Text>
  );
}

const permissions: Record<RolePermission, string> = {
  administrator: 'Administrador',
  ban_members: 'Banear miembros',
  connect_voice: 'Conectarse a voz',
  create_invites: 'Crear invitaciones',
  manage_channels: 'Gestionar canales',
  manage_emojis: 'Gestionar emojis',
  add_reactions: 'Reaccionar a mensajes',
  manage_messages: 'Gestionar mensajes',
  manage_roles: 'Gestionar roles',
  mention_everyone: 'Mencionar roles y a todos',
  send_messages: 'Enviar mensajes',
  speak: 'Hablar',
  view_channels: 'Ver canales',
};
const eligibilityKeys = [
  'ban_members',
  'connect_voice',
  'create_invites',
  'manage_channels',
  'manage_messages',
  'manage_roles',
  'send_messages',
  'speak',
  'view_channels',
] as const;

function PermissionSection({
  presentation,
}: {
  presentation?: MemberPermissionPresentation;
}): ReactElement {
  return (
    <View accessibilityLabel="Permisos efectivos" style={styles.section}>
      <Text accessibilityRole="header" style={styles.subtitle}>
        Permisos efectivos
      </Text>
      {presentation ? (
        <PermissionDetails presentation={presentation} />
      ) : (
        <Text style={styles.hint}>
          Seleccioná un miembro y cargá sus asignaciones para ver la presentación de el
          servidor.
        </Text>
      )}
    </View>
  );
}

function PermissionDetails({
  presentation,
}: {
  presentation: MemberPermissionPresentation;
}): ReactElement {
  return (
    <>
      <PermissionIdentity presentation={presentation} />
      <PermissionEligibility presentation={presentation} />
      <PermissionRestrictions presentation={presentation} />
    </>
  );
}

function PermissionIdentity({
  presentation,
}: {
  presentation: MemberPermissionPresentation;
}): ReactElement {
  return (
    <View style={admin.wrap}>
      {presentation.isOwner && <Text style={admin.badge}>Propietario</Text>}
      {presentation.isAdministrator && <Text style={admin.badge}>Administrador</Text>}
      <Text style={admin.muted}>
        A nivel del servidor. Los permisos de cada canal pueden variar.
      </Text>
    </View>
  );
}

function PermissionEligibility({
  presentation,
}: {
  presentation: MemberPermissionPresentation;
}): ReactElement {
  return (
    <View style={styles.permissionList}>
      {eligibilityKeys.map(permission => {
        const restricted =
          permission === 'send_messages' || permission === 'speak'
            ? presentation.restrictedPermissions.includes(permission)
            : false;
        return (
          <View
            key={permission}
            accessible
            accessibilityLabel={`${permissions[permission]}: ${presentation.eligibility[permission] ? 'permitido' : 'no permitido'}${restricted ? ', restringido' : ''}`}
            style={[admin.row, { minHeight: 28 }]}>
            <Text style={[admin.body, admin.grow]}>{permissions[permission]}</Text>
            <Text style={admin.muted}>
              {restricted
                ? 'Restringido'
                : presentation.eligibility[permission]
                  ? '✓'
                  : '—'}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

function PermissionRestrictions({
  presentation,
}: {
  presentation: MemberPermissionPresentation;
}): ReactElement {
  const restrictions =
    presentation.restrictedPermissions
      .map(permission => permissions[permission])
      .join(', ') || 'ninguna';
  return (
    <>
      <Text style={styles.text}>Restricciones activas: {restrictions}.</Text>
      {presentation.muteExpiresAt && (
        <Text style={admin.muted}>
          Silenciado hasta {new Date(presentation.muteExpiresAt).toLocaleString('es-AR')}.
        </Text>
      )}
      <Text style={styles.text}>Evaluado en: {presentation.evaluatedAt}.</Text>
    </>
  );
}
