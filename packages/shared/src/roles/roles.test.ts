import { describe, expect, it } from 'vitest';
import {
  RoleError,
  mergeRoleCatalog,
  createGatewayRolesAdapter,
  useCreateRole,
  useDefaultRole,
  useDeleteRole,
  useRoleCatalog,
  useRoleMembers,
  validateRoleName,
  validateRolePermissions,
  useEditRolePermissions,
} from '../index';
import { role, secondRole } from './testFixtures';
import type {
  CreateRoleInput,
  SelectDefaultRoleInput,
  DeleteRoleInput,
  ReplaceRolePermissionsInput,
  RoleErrorCode,
  RolePage,
  RolePermission,
  RoleMember,
  RoleMemberPage,
  RoleMembersAdapter,
  RolesAdapter,
  ServerRole,
} from '../index';

describe('shared role name contract', () => {
  it.each(['', ' ', '   ', 'a'.repeat(101), '😀'.repeat(101)])(
    'rejects blank or overlong normalized names (%s)',
    (name) => {
      expect(validateRoleName(name)).toMatchObject({
        input: undefined,
        nameError: expect.any(String),
      });
    },
  );
  it.each([
    'A',
    'a'.repeat(100),
    '😀'.repeat(100),
    `   ${'a'.repeat(100)}  `,
    '  Study  TEAM  ',
    'Member',
  ])('accepts printable normalized code points (%s)', (name) => {
    expect(validateRoleName(name)).toEqual({
      input: { name: name.trim() },
      nameError: undefined,
    });
    // Names are deliberately non-unique; a second validation has the same result.
    expect(validateRoleName(name).input?.name).toBe(name.trim());
  });
  const nonPrintable = [
    '\r',
    '\n',
    '\t',
    '\0',
    '\u007f',
    '\u0085',
    '\u200b',
    '\u202e',
    '\ue000',
    '\u0378',
    '\ud800',
    '\u00a0',
    '\u1680',
    '\u2003',
    '\u2028',
    '\u2029',
    '\u202f',
    '\u3000',
  ];
  it.each(
    nonPrintable.flatMap((character) => [
      `${character}Valid`,
      `Valid${character}`,
      `Va${character}lid`,
    ]),
  )(
    'rejects the original non-printable string before trimming (%j)',
    (name) => {
      expect(validateRoleName(name).input).toBeUndefined();
      expect(validateRoleName(name).nameError).toEqual(expect.any(String));
    },
  );
  it('exports the additive shared capability and safe error categories', () => {
    expect([
      createGatewayRolesAdapter,
      useRoleCatalog,
      useCreateRole,
      useDeleteRole,
    ]).toEqual([
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
    ]);
    const codes: RoleErrorCode[] = [
      'session_expired',
      'forbidden',
      'unavailable',
      'invalid_input',
      'invalid_cursor',
      'service_unavailable',
      'network_error',
      'unexpected_response',
      'creation_uncertain',
      'default_selection_uncertain',
      'invalid_selection',
      'default_role',
      'version_conflict',
      'deletion_uncertain',
      'cancelled',
      'own_administrator_removal',
      'conflict',
      'update_uncertain',
    ];
    for (const code of codes) {
      const error = new RoleError(code);
      expect(error).toBeInstanceOf(Error);
      expect(error.code).toBe(code);
      expect(error.message.length).toBeGreaterThan(0);
      expect(error.message).not.toContain('Missing required permission');
    }
  });
  it('exports default selection with operation-specific safe feedback', () => {
    expect(useDefaultRole).toEqual(expect.any(Function));
    expect(new RoleError('invalid_selection').message).not.toMatch(/nombre/i);
    expect(new RoleError('default_selection_uncertain').message).not.toMatch(
      /crea/i,
    );
  });
});

describe('additive public role-member capability', () => {
  it('exports the member hook on a separate adapter capability', () => {
    expect(useRoleMembers).toEqual(expect.any(Function));
    const catalog: RolesAdapter = {
      list: async () => ({ roles: [], nextCursor: null }),
      create: async () => {
        throw new RoleError('forbidden');
      },
      selectDefault: async () => {
        throw new RoleError('forbidden');
      },
      replacePermissions: async () => {
        throw new RoleError('forbidden');
      },
      delete: async (): Promise<void> => {
        throw new RoleError('forbidden');
      },
    };
    expect(catalog).not.toHaveProperty('listMembers');
    const gateway: RolesAdapter & RoleMembersAdapter =
      createGatewayRolesAdapter({ apiBaseUrl: 'https://gateway.test' });
    expect(gateway.listMembers).toEqual(expect.any(Function));
  });
});

// These consumer declarations also require the barrel to export the data contract.
// No production implementation or declaration stub is introduced by Testing.
export type RoleConsumerContract = {
  role: ServerRole;
  permission: RolePermission;
  page: RolePage;
  input: CreateRoleInput;
  selection: SelectDefaultRoleInput;
  deletion: DeleteRoleInput;
  replacement: ReplaceRolePermissionsInput;
  adapter: RolesAdapter;
  member: RoleMember;
  memberPage: RoleMemberPage;
  membersAdapter: RoleMembersAdapter;
};

describe('shared complete permission set validation', () => {
  const all: RolePermission[] = [
    'administrator',
    'ban_members',
    'connect_voice',
    'create_invites',
    'manage_channels',
    'manage_messages',
    'manage_roles',
    'send_messages',
    'speak',
    'view_channels',
  ];
  it('exports validation and the shared edit hook', () => {
    expect(validateRolePermissions).toEqual(expect.any(Function));
    expect(useEditRolePermissions).toEqual(expect.any(Function));
  });
  it.each([{ permissions: [] }, { permissions: all }])(
    'accepts the complete published vocabulary including empty (%j)',
    ({ permissions }) => {
      expect(validateRolePermissions({ permissions, version: 1 })).toEqual({
        input: { permissions, version: 1 },
        permissionsError: undefined,
        versionError: undefined,
      });
    },
  );
  it('copies, sorts and deduplicates without modifying the caller', () => {
    const permissions = Object.freeze([
      'view_channels',
      'manage_messages',
      'view_channels',
    ]);
    const input = Object.freeze({
      permissions,
      version: Number.MAX_SAFE_INTEGER,
    });
    const result = validateRolePermissions(input);
    expect(result.input).toEqual({
      permissions: ['manage_messages', 'view_channels'],
      version: Number.MAX_SAFE_INTEGER,
    });
    expect(result.input?.permissions).not.toBe(permissions);
    expect(permissions).toEqual([
      'view_channels',
      'manage_messages',
      'view_channels',
    ]);
  });
  it.each(
    [
      undefined,
      null,
      {},
      [],
      'permissions',
      { version: 1 },
      { permissions: 'view_channels', version: 1 },
      { permissions: new Set(['speak']), version: 1 },
      { permissions: ['root'], version: 1 },
      { permissions: Array(2), version: 1 },
      { permissions: ['VIEW_CHANNELS'], version: 1 },
      { permissions: [null, 1, {}], version: 1 },
    ].map((input) => ({ input })),
  )(
    'rejects runtime permission input (%j) with safe field feedback',
    ({ input }) => {
      const result = validateRolePermissions(input);
      expect(result.input).toBeUndefined();
      expect(result.permissionsError).toEqual(expect.any(String));
      expect(result.permissionsError).not.toContain('root');
    },
  );
  it.each([
    undefined,
    null,
    0,
    -1,
    1.5,
    NaN,
    Infinity,
    -Infinity,
    Number.MAX_SAFE_INTEGER + 1,
    '1',
    true,
    1n,
  ])(
    'rejects a nonpositive, coerced or unrepresentable version (%s)',
    (version) => {
      const result = validateRolePermissions({
        permissions: ['speak'],
        version,
      });
      expect(result.input).toBeUndefined();
      expect(result.versionError).toEqual(expect.any(String));
    },
  );
  it.each([1, Number.MAX_SAFE_INTEGER])(
    'retains the observed safe version %s',
    (version) => {
      expect(
        validateRolePermissions({ permissions: [], version }).input,
      ).toEqual({ permissions: [], version });
    },
  );
});

describe('role catalog presentation merge', () => {
  it('does not mutate frozen catalog inputs or role snapshots', () => {
    const first = Object.freeze({ ...role });
    const created = Object.freeze({ ...secondRole });
    const catalog = Object.freeze([created, first]);
    expect(mergeRoleCatalog(catalog, created)).toEqual([first, created]);
    expect(catalog).toEqual([created, first]);
    expect(created).toEqual(secondRole);
  });

  it('uses UUID identity even when role names are equal', () => {
    expect(mergeRoleCatalog([role], secondRole)).toEqual([role, secondRole]);
    expect(role.name).toBe(secondRole.name);
  });

  it('orders by hierarchy position and then UUID, without a created row', () => {
    const tied = { ...secondRole, hierarchyPosition: role.hierarchyPosition };
    const earlier = {
      ...role,
      id: '00000000-0000-4000-8000-000000000001',
      hierarchyPosition: 0,
    };
    expect(mergeRoleCatalog([tied, role, earlier])).toEqual([
      earlier,
      role,
      tied,
    ]);
    expect(mergeRoleCatalog([])).toEqual([]);
  });

  it('adds a confirmed tail row beyond the first fifty rows', () => {
    const page = Array.from({ length: 50 }, (_, index) => ({
      ...role,
      id: `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      hierarchyPosition: index,
    }));
    const created = { ...secondRole, hierarchyPosition: 80 };
    expect(mergeRoleCatalog(page, created)).toEqual([...page, created]);
  });

  it('represents a confirmed UUID once when a later catalog page includes it', () => {
    expect(
      mergeRoleCatalog([role, secondRole, secondRole], secondRole),
    ).toEqual([role, secondRole]);
  });

  it('prefers the current catalog row and last catalog duplicate over a creation snapshot', () => {
    const current = {
      ...secondRole,
      name: 'Current name',
      version: 3,
      hierarchyPosition: 0,
    };
    expect(mergeRoleCatalog([role, secondRole, current], secondRole)).toEqual([
      current,
      role,
    ]);
  });
});
