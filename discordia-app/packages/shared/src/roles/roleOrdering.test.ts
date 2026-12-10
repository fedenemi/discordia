import { describe, expect, it } from 'vitest';
import {
  roleDropReference,
  roleOrderAvailability,
  roleOrderMoveAvailability,
  type RoleOrderAuthority,
} from './roleOrdering';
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

  it('moves a role any distance with one relative command', () => {
    const fourth: ServerRole = {
      ...role,
      id: '66666666-6666-4666-8666-666666666666',
      name: 'Cuarto',
      hierarchyPosition: 4,
    };
    const roles = [base, role, secondRole, third, fourth];
    expect(
      roleOrderMoveAvailability(roles, fourth.id, role.id, owner, true)
        .proposal,
    ).toMatchObject({
      direction: 'up',
      beforeRoleId: role.id,
      destinationLabel: `antes de ${role.name}`,
    });
    expect(
      roleOrderMoveAvailability(roles, role.id, null, owner, true).proposal,
    ).toMatchObject({
      direction: 'down',
      beforeRoleId: null,
      destinationLabel: 'después de Cuarto',
    });
    expect(
      roleOrderMoveAvailability(roles, role.id, fourth.id, owner, true)
        .proposal,
    ).toMatchObject({ direction: 'down', beforeRoleId: fourth.id });
    for (const reference of [role.id, secondRole.id, base.id, 'missing']) {
      expect(
        roleOrderMoveAvailability(roles, role.id, reference, owner, true),
      ).toEqual({ reason: 'edge' });
    }
  });

  it('applies the hierarchy and grant limits to every role a move passes', () => {
    const roles = [role, secondRole, third];
    const manager: RoleOrderAuthority = {
      ...owner,
      isOwner: false,
      isAdministrator: true,
      strongestAssignedPosition: 1,
    };
    expect(
      roleOrderMoveAvailability(roles, third.id, role.id, manager, true),
    ).toEqual({ reason: 'hierarchy_boundary' });
    expect(
      roleOrderMoveAvailability(roles, third.id, secondRole.id, manager, true)
        .proposal,
    ).toMatchObject({ beforeRoleId: secondRole.id });
    const limited: RoleOrderAuthority = {
      ...manager,
      isAdministrator: false,
      strongestAssignedPosition: 0,
      effectivePermissions: role.permissions,
    };
    const guarded = [
      role,
      { ...secondRole, permissions: ['ban_members' as const] },
      third,
      {
        ...third,
        id: '77777777-7777-4777-8777-777777777777',
        hierarchyPosition: 4,
      },
    ];
    expect(
      roleOrderMoveAvailability(guarded, role.id, null, limited, true),
    ).toEqual({ reason: 'grant_boundary' });
    expect(
      roleOrderMoveAvailability(guarded, third.id, null, limited, true)
        .proposal,
    ).toBeDefined();
  });

  it('translates a drop on any row into the move reference', () => {
    const roles = [role, secondRole, third, base];
    expect(roleDropReference(roles, third.id, role.id)).toBe(role.id);
    expect(roleDropReference(roles, role.id, secondRole.id)).toBe(third.id);
    expect(roleDropReference(roles, role.id, third.id)).toBeNull();
    expect(roleDropReference(roles, role.id, base.id)).toBeNull();
    expect(roleDropReference(roles, third.id, base.id)).toBeUndefined();
    expect(roleDropReference(roles, role.id, role.id)).toBeUndefined();
    expect(roleDropReference(roles, base.id, role.id)).toBeUndefined();
    expect(roleDropReference(roles, role.id, 'missing')).toBeUndefined();
  });
});
