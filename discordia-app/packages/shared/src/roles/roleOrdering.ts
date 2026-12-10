import type { RolePermission, ServerRole } from './roles';

export type RoleOrderDirection = 'up' | 'down';

export type RoleOrderAuthority = Readonly<{
  ready: boolean;
  canManageRoles: boolean;
  isOwner: boolean;
  isAdministrator: boolean;
  strongestAssignedPosition: number | null;
  effectivePermissions: readonly RolePermission[];
}>;

export type RoleOrderProposal = Readonly<{
  roleId: string;
  roleName: string;
  direction: RoleOrderDirection;
  beforeRoleId: string | null;
  destinationLabel: string;
}>;

export type RoleOrderAvailability = Readonly<{
  proposal?: RoleOrderProposal;
  reason?:
    | 'catalog_incomplete'
    | 'base_role'
    | 'not_authorized'
    | 'hierarchy_boundary'
    | 'grant_boundary'
    | 'edge';
}>;

function positiveRoles(roles: readonly ServerRole[]): readonly ServerRole[] {
  return roles
    .filter((role) => role.hierarchyPosition > 0)
    .sort((left, right) =>
      left.hierarchyPosition !== right.hierarchyPosition
        ? left.hierarchyPosition - right.hierarchyPosition
        : left.id.localeCompare(right.id),
    );
}

function crossesGrantBoundary(
  authority: RoleOrderAuthority,
  affected: readonly ServerRole[],
): boolean {
  if (authority.isOwner || authority.isAdministrator) return false;
  const grants = new Set(authority.effectivePermissions);
  return affected.some((role) =>
    role.permissions.some((permission) => !grants.has(permission)),
  );
}

/** Build a Servers command that places `roleId` immediately before
 * `beforeRoleId`, or in the weakest positive slot when it is `null`, without
 * changing the confirmed collection. Servers expresses a move of any distance
 * as this one relative command, so a long drag is still a single write. Lower
 * positive positions are stronger. The fixed position-zero role is never a
 * target or reference, non-owners remain strictly below their strongest
 * explicit positive assignment, and every role the move passes counts for the
 * grant boundary. */
export function roleOrderMoveAvailability(
  roles: readonly ServerRole[],
  roleId: string,
  beforeRoleId: string | null,
  authority: RoleOrderAuthority,
  catalogComplete: boolean,
): RoleOrderAvailability {
  if (!catalogComplete || !authority.ready) {
    return { reason: 'catalog_incomplete' };
  }
  const role = roles.find((candidate) => candidate.id === roleId);
  if (!role) return { reason: 'catalog_incomplete' };
  if (role.hierarchyPosition === 0) return { reason: 'base_role' };
  if (!authority.canManageRoles) return { reason: 'not_authorized' };

  const ordered = positiveRoles(roles);
  const index = ordered.findIndex((candidate) => candidate.id === roleId);
  const slot =
    beforeRoleId === null
      ? ordered.length
      : ordered.findIndex((candidate) => candidate.id === beforeRoleId);
  // Before itself or before its current successor is where it already is.
  if (index < 0 || slot < 0 || slot === index || slot === index + 1) {
    return { reason: 'edge' };
  }

  const direction: RoleOrderDirection = slot < index ? 'up' : 'down';
  const beforeRole = ordered[slot] ?? null;
  const crossed =
    direction === 'up'
      ? ordered.slice(slot, index)
      : ordered.slice(index + 1, slot);
  const ceiling = authority.strongestAssignedPosition;
  if (
    !authority.isOwner &&
    (ceiling === null ||
      role.hierarchyPosition <= ceiling ||
      (beforeRole !== null && beforeRole.hierarchyPosition <= ceiling))
  ) {
    return { reason: 'hierarchy_boundary' };
  }
  if (crossesGrantBoundary(authority, [role, ...crossed])) {
    return { reason: 'grant_boundary' };
  }

  return {
    proposal: {
      roleId: role.id,
      roleName: role.name,
      direction,
      beforeRoleId: beforeRole?.id ?? null,
      destinationLabel:
        direction === 'up'
          ? `antes de ${crossed[0].name}`
          : `después de ${crossed[crossed.length - 1].name}`,
    },
  };
}

/** The one-step form of {@link roleOrderMoveAvailability}, for the Up and Down
 * controls: the reference is the role that ends up right after the moved one. */
export function roleOrderAvailability(
  roles: readonly ServerRole[],
  roleId: string,
  direction: RoleOrderDirection,
  authority: RoleOrderAuthority,
  catalogComplete: boolean,
): RoleOrderAvailability {
  const ordered = positiveRoles(roles);
  const index = ordered.findIndex((candidate) => candidate.id === roleId);
  const reference = ordered[direction === 'up' ? index - 1 : index + 2];
  const atEdge =
    index >= 0 &&
    (direction === 'up' ? index === 0 : index === ordered.length - 1);
  return roleOrderMoveAvailability(
    roles,
    roleId,
    // At an edge the role is passed as its own reference so the rule reports it.
    atEdge ? roleId : (reference?.id ?? null),
    authority,
    catalogComplete,
  );
}

/** Translate dropping `draggedId` on the row of `targetId` into the reference
 * role of a move command: the dragged role takes the target's place, so it goes
 * before the target when dragged towards the strong end and after it when
 * dragged towards the weak end. `null` means the weakest positive slot, which
 * is also what a drop on the fixed base role means. `undefined` means the drop
 * names no move. */
export function roleDropReference(
  roles: readonly ServerRole[],
  draggedId: string,
  targetId: string,
): string | null | undefined {
  if (draggedId === targetId) return undefined;
  const ordered = positiveRoles(roles);
  const from = ordered.findIndex((candidate) => candidate.id === draggedId);
  if (from < 0) return undefined;
  const to = ordered.findIndex((candidate) => candidate.id === targetId);
  if (to < 0) {
    const base = roles.some(
      (candidate) =>
        candidate.id === targetId && candidate.hierarchyPosition === 0,
    );
    return base && from !== ordered.length - 1 ? null : undefined;
  }
  return to < from ? ordered[to].id : (ordered[to + 1]?.id ?? null);
}

export function roleOrderReasonMessage(
  reason: RoleOrderAvailability['reason'],
): string | undefined {
  switch (reason) {
    case 'catalog_incomplete':
      return 'Cargá el catálogo completo para ordenar los roles.';
    case 'base_role':
      return 'Rol base: su posición es fija.';
    case 'not_authorized':
      return 'No administrable con tus permisos actuales.';
    case 'hierarchy_boundary':
      return 'No administrable por el límite de tu jerarquía.';
    case 'grant_boundary':
      return 'No administrable porque el movimiento cruza permisos que no podés delegar.';
    default:
      return undefined;
  }
}
