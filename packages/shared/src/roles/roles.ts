/** Shared, presentation-ready role data and safe feedback for the Servers v1
 * Gateway capability. Servers remains authoritative for grants, defaults,
 * hierarchy placement, and every authorization decision.
 */
export type RolePermission =
  | 'administrator'
  | 'ban_members'
  | 'connect_voice'
  | 'create_invites'
  | 'manage_channels'
  | 'manage_messages'
  | 'manage_roles'
  | 'send_messages'
  | 'speak'
  | 'view_channels';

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
  nextCursor: string | null;
}>;

export type CreateRoleInput = Readonly<{ name: string }>;

/** The consumer-sized Gateway boundary keeps UI code independent of HTTP.
 * Cancellation stops local waiting; it cannot roll back a create already
 * accepted by Servers, so uncertain creates require explicit acknowledgement.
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
}>;

export type RoleErrorCode =
  | 'session_expired'
  | 'forbidden'
  | 'unavailable'
  | 'invalid_input'
  | 'invalid_cursor'
  | 'service_unavailable'
  | 'network_error'
  | 'unexpected_response'
  | 'creation_uncertain'
  | 'cancelled';

const roleErrorMessages: Record<RoleErrorCode, string> = {
  session_expired: 'La sesión terminó. Volvé a iniciar sesión.',
  forbidden: 'No tenés permiso para completar esta operación con los roles.',
  unavailable: 'Este servidor no está disponible.',
  invalid_input: 'Revisá el nombre del rol y volvé a intentar.',
  invalid_cursor: 'La lista cambió. Actualizá los roles desde el principio.',
  service_unavailable:
    'El servicio de roles no está disponible temporalmente. Intentá más tarde.',
  network_error:
    'No pudimos cargar los roles. Revisá la conexión e intentá de nuevo.',
  unexpected_response:
    'El servidor devolvió una respuesta inesperada. Actualizá los roles.',
  creation_uncertain:
    'No pudimos confirmar la creación. El rol puede haberse creado; actualizá la lista y reconocé el riesgo de crear otro antes de volver a enviar.',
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
