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

export type RolePage = Readonly<{
  roles: readonly ServerRole[];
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

/** The consumer-sized Gateway boundary keeps UI code independent of HTTP.
 * Servers rechecks every selection, including the current default; returned
 * grant metadata never authorizes a client command. Cancellation can stop
 * local waiting but cannot roll back a dispatched create or selection, so the
 * adapter reports those outcomes as uncertain instead of retrying them.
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
  | 'cancelled';

const roleErrorMessages: Record<RoleErrorCode, string> = {
  session_expired: 'La sesión terminó. Volvé a iniciar sesión.',
  forbidden: 'No tenés permiso para completar esta operación con los roles.',
  unavailable: 'Este servidor no está disponible.',
  invalid_input: 'Revisá los datos enviados y volvé a intentar.',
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
