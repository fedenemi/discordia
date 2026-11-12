/** Shared, presentation-ready role data and safe feedback for the Servers v1
 * Gateway capability. Servers remains authoritative for grants, defaults,
 * hierarchy placement, and every authorization decision.
 */
export const ROLE_PERMISSION_VALUES = [
  'administrator',
  'add_reactions',
  'ban_members',
  'connect_voice',
  'create_invites',
  'manage_channels',
  'manage_emojis',
  'manage_messages',
  'manage_roles',
  'mention_everyone',
  'send_messages',
  'speak',
  'view_channels',
] as const;

/** Role reads and editing share the Servers permission vocabulary. */
export const ROLE_PERMISSION_READ_VALUES = ROLE_PERMISSION_VALUES;
export type RolePermission = (typeof ROLE_PERMISSION_READ_VALUES)[number];

export type ServerRole = Readonly<{
  id: string;
  serverId: string;
  name: string;
  permissions: readonly RolePermission[];
  hierarchyPosition: number;
  version: number;
  isDefault: boolean;
}>;

/**
 * Merge catalog snapshots with an acknowledged create response for display.
 * UUID is identity because names may repeat; the last catalog row wins when
 * pages overlap, and a current catalog row wins over an older create snapshot.
 * Returning a sorted copy preserves hierarchy/UUID order without mutating input.
 */
export function mergeRoleCatalog(
  catalogRoles: readonly ServerRole[],
  createdRole?: ServerRole,
): readonly ServerRole[] {
  const rolesById = new Map<string, ServerRole>();
  for (const role of catalogRoles) rolesById.set(role.id, role);
  if (createdRole && !rolesById.has(createdRole.id)) {
    rolesById.set(createdRole.id, createdRole);
  }
  return [...rolesById.values()].sort(compareRoles);
}

function compareRoles(left: ServerRole, right: ServerRole): number {
  if (left.hierarchyPosition !== right.hierarchyPosition) {
    return left.hierarchyPosition - right.hierarchyPosition;
  }
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

export type RolePage = Readonly<{
  roles: readonly ServerRole[];
  /** Exact Servers access revision observed with this catalog page. Legacy
   * test adapters may omit it, but ordering remains disabled without it. */
  accessVersion?: string;
  nextCursor: string | null;
}>;

/** A role assignment is identified by its membership incarnation, not only by
 * the user it currently references. A person can leave and rejoin, producing
 * a different membership row for the same user.
 */
export type RoleMember = Readonly<{
  membershipId: string;
  userId: string;
}>;

export type RoleMemberPage = Readonly<{
  members: readonly RoleMember[];
  nextCursor: string | null;
}>;

export type CreateRoleInput = Readonly<{ name: string }>;

export type DeleteRoleInput = Readonly<{ roleId: string; version: number }>;

/** Move one positive role immediately before another positive role. A null
 * reference moves it to the weakest positive position. Servers owns every
 * authority, hierarchy and grant-ceiling decision. */
export type ReorderRoleInput = Readonly<{
  roleId: string;
  beforeRoleId: string | null;
  accessVersion: string;
}>;

export type ReorderRoleResult = Readonly<{
  role: ServerRole;
  accessVersion: string;
}>;

/** A complete explicit grant replacement tied to the role revision observed
 * in the catalog. A real replacement advances that revision on Servers; a
 * checked no-op may retain it, so clients must never increment it themselves.
 */
export type ReplaceRolePermissionsInput = Readonly<{
  permissions: readonly RolePermission[];
  version: number;
}>;

/** The consumer-sized Gateway boundary keeps UI code independent of HTTP.
 * Servers rechecks every selection, permission edit, and deletion; returned
 * grant metadata never authorizes a client command. Cancellation can stop
 * local waiting but cannot roll back a dispatched mutation, so uncertain create,
 * selection, permission replacement, ordering, and deletion outcomes are not retried.
 */
export type RolesAdapter = Readonly<{
  list(
    serverId: string,
    cursor: string | null,
    signal: AbortSignal,
  ): Promise<RolePage>;
  create(
    serverId: string,
    input: CreateRoleInput,
    signal: AbortSignal,
  ): Promise<ServerRole>;
  selectDefault(
    serverId: string,
    input: SelectDefaultRoleInput,
    signal: AbortSignal,
  ): Promise<ServerRole>;
  replacePermissions(
    serverId: string,
    roleId: string,
    input: ReplaceRolePermissionsInput,
    signal: AbortSignal,
  ): Promise<ServerRole>;
  reorder?(
    serverId: string,
    input: ReorderRoleInput,
    signal: AbortSignal,
  ): Promise<ReorderRoleResult>;
  delete(
    serverId: string,
    input: DeleteRoleInput,
    signal: AbortSignal,
  ): Promise<void>;
}>;

export type SelectDefaultRoleInput = Readonly<{ roleId: string }>;

/** The bounded, public Gateway read for one role's assigned membership rows.
 * Each page is authorized independently by Servers; accumulated pages are not
 * an atomic snapshot or a continuing grant of access.
 */
export type RoleMembersAdapter = Readonly<{
  listMembers(
    serverId: string,
    roleId: string,
    cursor: string | null,
    signal: AbortSignal,
  ): Promise<RoleMemberPage>;
}>;

export type RoleErrorCode =
  | 'session_expired'
  | 'forbidden'
  | 'unavailable'
  | 'invalid_input'
  | 'invalid_cursor'
  | 'service_unavailable'
  | 'invalid_selection'
  | 'network_error'
  | 'unexpected_response'
  | 'creation_uncertain'
  | 'default_selection_uncertain'
  | 'default_role'
  | 'version_conflict'
  | 'reorder_uncertain'
  | 'deletion_uncertain'
  | 'own_administrator_removal'
  | 'conflict'
  | 'update_uncertain'
  | 'assignment_uncertain'
  | 'cancelled';

const roleErrorMessages: Record<RoleErrorCode, string> = {
  session_expired: 'La sesión terminó. Volvé a iniciar sesión.',
  forbidden: 'No tenés permiso para completar esta operación con los roles.',
  unavailable: 'Este servidor no está disponible.',
  invalid_input: 'Revisá los datos de roles y miembros y volvé a intentar.',
  invalid_cursor: 'La lista cambió. Actualizá los roles desde el principio.',
  service_unavailable:
    'El servicio de roles no está disponible temporalmente. Intentá más tarde.',
  invalid_selection: 'Seleccioná un rol disponible y volvé a intentar.',
  network_error:
    'No pudimos cargar los roles. Revisá la conexión e intentá de nuevo.',
  unexpected_response:
    'El servidor devolvió una respuesta inesperada. Actualizá los roles.',
  creation_uncertain:
    'No pudimos confirmar la creación. El rol puede haberse creado; actualizá la lista y reconocé el riesgo de crear otro antes de volver a enviar.',
  default_selection_uncertain:
    'No pudimos confirmar el cambio del rol predeterminado. Actualizá la lista antes de volver a seleccionar.',
  default_role: 'No se puede eliminar el rol predeterminado.',
  version_conflict:
    'El estado cambió desde que lo cargaste. Actualizá la información y revisá los cambios antes de volver a intentar.',
  reorder_uncertain:
    'No pudimos confirmar el nuevo orden. Conservamos el orden confirmado y volvimos a consultar el catálogo; revisalo antes de decidir si querés intentar otro movimiento.',
  deletion_uncertain:
    'No pudimos confirmar si se eliminó el rol. Actualizá la lista y reconocé el riesgo antes de volver a intentar.',
  own_administrator_removal:
    'No podés quitarte el permiso de administrador del rol que tenés asignado.',
  conflict:
    'El rol entró en conflicto con otro cambio. Actualizá la lista y revisá los permisos antes de volver a guardar.',
  update_uncertain:
    'No pudimos confirmar la actualización. Actualizá la lista y revisá los permisos antes de volver a intentar.',
  assignment_uncertain:
    'No pudimos confirmar el cambio de asignación. Actualizá la información antes de volver a intentarlo.',
  cancelled: 'La operación fue cancelada.',
};

/** Keep upstream details and exception messages out of user-facing feedback.
 * The stable code drives recovery while this message remains safe to display.
 */
export class RoleError extends Error {
  constructor(public readonly code: RoleErrorCode) {
    super(roleErrorMessages[code]);
    this.name = 'RoleError';
  }
}

/** Validate the original string before trimming, matching Servers' rule that
 * only ordinary ASCII spaces may surround a name. Code-point counting keeps
 * astral characters within the same limit as the owning service; names remain
 * case-sensitive and non-unique.
 */
export function validateRoleName(name: string): {
  input: CreateRoleInput | undefined;
  nameError: string | undefined;
} {
  if (typeof name !== 'string') {
    return {
      input: undefined,
      nameError: 'Ingresá un nombre para el rol.',
    };
  }

  for (const character of name) {
    if (character !== ' ' && /[\p{C}\p{Z}]/u.test(character)) {
      return {
        input: undefined,
        nameError: 'Usá un nombre sin caracteres de control ni separadores.',
      };
    }
  }

  const normalized = name.trim();
  if (!normalized) {
    return {
      input: undefined,
      nameError: 'Ingresá un nombre para el rol.',
    };
  }
  if ([...normalized].length > 100) {
    return {
      input: undefined,
      nameError: 'El nombre del rol puede tener hasta 100 caracteres.',
    };
  }
  return { input: { name: normalized }, nameError: undefined };
}

function isPermission(value: unknown): value is RolePermission {
  return ROLE_PERMISSION_READ_VALUES.includes(value as RolePermission);
}

/** Validate a complete permission set at the shared runtime boundary. Grants
 * are explicit values, not the actor's effective access; sorting and
 * deduplication give arrays mathematical set semantics without mutating the
 * caller. The observed revision must be a positive safe integer because a
 * larger JSON integer would already be rounded by JavaScript before dispatch.
 */
export function validateRolePermissions(input: unknown): {
  input: ReplaceRolePermissionsInput | undefined;
  permissionsError: string | undefined;
  versionError: string | undefined;
} {
  const record =
    typeof input === 'object' && input !== null && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : undefined;
  const permissions = record?.permissions;
  const permissionValues = Array.isArray(permissions)
    ? Array.from(permissions)
    : undefined;
  const normalizedPermissions = permissionValues?.every(isPermission)
    ? [...new Set(permissionValues as RolePermission[])].sort()
    : undefined;
  const validPermissions = normalizedPermissions !== undefined;
  const version = record?.version;
  const validVersion =
    typeof version === 'number' && Number.isSafeInteger(version) && version > 0;
  return {
    input:
      validPermissions && validVersion
        ? {
            permissions: normalizedPermissions,
            version: version as number,
          }
        : undefined,
    permissionsError: validPermissions
      ? undefined
      : 'Elegí permisos válidos para el rol.',
    versionError: validVersion
      ? undefined
      : 'La versión del rol no es válida. Actualizá la lista antes de guardar.',
  };
}
