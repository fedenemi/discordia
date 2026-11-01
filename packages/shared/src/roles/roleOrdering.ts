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

/** Build a relative Servers command without changing the confirmed collection.
 * Lower positive positions are stronger. The fixed position-zero role is never
 * a target or reference, and non-owners remain strictly below their strongest
 * explicit positive assignment. */
export function roleOrderAvailability(
  roles: readonly ServerRole[],
  roleId: string,
  direction: RoleOrderDirection,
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
  const destination = direction === 'up' ? index - 1 : index + 1;
  if (index < 0 || destination < 0 || destination >= ordered.length) {
    return { reason: 'edge' };
  }

  const crossed = ordered[destination];
  const beforeRole =
    direction === 'up' ? crossed : (ordered[index + 2] ?? null);
  const ceiling = authority.strongestAssignedPosition;
  if (
    !authority.isOwner &&
    (ceiling === null ||
      role.hierarchyPosition <= ceiling ||
      (beforeRole !== null && beforeRole.hierarchyPosition <= ceiling))
  ) {
    return { reason: 'hierarchy_boundary' };
  }
  if (crossesGrantBoundary(authority, [role, crossed])) {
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
          ? `antes de ${crossed.name}`
          : `después de ${crossed.name}`,
    },
  };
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
