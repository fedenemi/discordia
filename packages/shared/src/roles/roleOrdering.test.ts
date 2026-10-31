import { describe, expect, it } from 'vitest';
import { roleOrderAvailability, type RoleOrderAuthority } from './roleOrdering';
import { role, secondRole, serverId } from './testFixtures';
import type { ServerRole } from './roles';

const third: ServerRole = {
  ...role,
  id: '44444444-4444-4444-8444-444444444444',
  hierarchyPosition: 3,
};
const base: ServerRole = {
  ...role,
  id: '55555555-5555-4555-8555-555555555555',
  hierarchyPosition: 0,
};
const owner: RoleOrderAuthority = {
  ready: true,
  canManageRoles: true,
  isOwner: true,
  isAdministrator: false,
  strongestAssignedPosition: null,
  effectivePermissions: [],
};

describe('role-order presentation rules', () => {
  it('builds relative up and down commands without changing the catalog', () => {
    const roles = [base, role, secondRole, third];
    expect(
      roleOrderAvailability(roles, secondRole.id, 'up', owner, true).proposal,
    ).toMatchObject({ beforeRoleId: role.id, direction: 'up' });
    expect(
      roleOrderAvailability(roles, secondRole.id, 'down', owner, true).proposal,
    ).toMatchObject({ beforeRoleId: null, direction: 'down' });
    expect(roles.map((item) => item.hierarchyPosition)).toEqual([0, 1, 2, 3]);
  });

  it('keeps the base role fixed and reports hierarchy edges', () => {
    const roles = [base, role, secondRole];
    expect(roleOrderAvailability(roles, base.id, 'down', owner, true)).toEqual({
      reason: 'base_role',
    });
    expect(roleOrderAvailability(roles, role.id, 'up', owner, true)).toEqual({
      reason: 'edge',
    });
  });

  it('prevents a non-owner from crossing their strongest assigned role', () => {
    const manager: RoleOrderAuthority = {
      ...owner,
      isOwner: false,
      isAdministrator: true,
      strongestAssignedPosition: 2,
    };
    const roles = [role, secondRole, third];
    expect(
      roleOrderAvailability(roles, secondRole.id, 'down', manager, true),
    ).toEqual({ reason: 'hierarchy_boundary' });
    expect(roleOrderAvailability(roles, third.id, 'up', manager, true)).toEqual(
      { reason: 'hierarchy_boundary' },
    );
  });

  it('blocks limited managers from crossing grants they cannot delegate', () => {
    const limited: RoleOrderAuthority = {
      ...owner,
      isOwner: false,
      strongestAssignedPosition: 1,
      effectivePermissions: ['manage_roles'],
    };
    const delegated = {
      ...third,
      permissions: ['administrator'] as const,
    };
    expect(
      roleOrderAvailability(
        [role, secondRole, delegated],
        secondRole.id,
        'down',
        limited,
        true,
      ),
    ).toEqual({ reason: 'grant_boundary' });
  });

  it('requires a complete compatible catalog and proven authority', () => {
    expect(
      roleOrderAvailability([role, secondRole], role.id, 'down', owner, false),
    ).toEqual({ reason: 'catalog_incomplete' });
    expect(
      roleOrderAvailability(
        [role, secondRole],
        role.id,
        'down',
        { ...owner, canManageRoles: false },
        true,
      ),
    ).toEqual({ reason: 'not_authorized' });
    expect(role.serverId).toBe(serverId);
  });
});
