import { describe, expect, it } from 'vitest';
import {
  RoleError,
  mergeRoleCatalog,
  createGatewayRolesAdapter,
  useCreateRole,
  useRoleCatalog,
  validateRoleName,
} from '../index';
import { role, secondRole } from './testFixtures';
import type {
  CreateRoleInput,
  RoleErrorCode,
  RolePage,
  RolePermission,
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
});

// These consumer declarations also require the barrel to export the data contract.
// No production implementation or declaration stub is introduced by Testing.
export type RoleConsumerContract = {
  role: ServerRole;
  permission: RolePermission;
  page: RolePage;
  input: CreateRoleInput;
  adapter: RolesAdapter;
};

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
