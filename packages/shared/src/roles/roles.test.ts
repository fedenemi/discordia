import { describe, expect, it } from 'vitest';
import {
  RoleError,
  createGatewayRolesAdapter,
  useCreateRole,
  useDefaultRole,
  useRoleCatalog,
  useRoleMembers,
  validateRoleName,
} from '../index';
import type {
  CreateRoleInput,
  SelectDefaultRoleInput,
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
    expect([createGatewayRolesAdapter, useRoleCatalog, useCreateRole]).toEqual([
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
      'cancelled',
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
  it('exports the member hook and adapter without extending catalog fixture requirements', () => {
    expect(useRoleMembers).toEqual(expect.any(Function));
    const catalog: RolesAdapter = {
      list: async () => ({ roles: [], nextCursor: null }),
      create: async () => {
        throw new RoleError('forbidden');
      },
      selectDefault: async () => {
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
  adapter: RolesAdapter;
  member: RoleMember;
  memberPage: RoleMemberPage;
  membersAdapter: RoleMembersAdapter;
};
