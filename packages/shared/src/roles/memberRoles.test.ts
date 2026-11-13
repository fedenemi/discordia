import { expect, expectTypeOf, it } from 'vitest';
import {
  createGatewayRolesAdapter,
  useMemberRoleAssignments,
  useRoleManagementMembers,
  type MemberPermissionPresentation,
  type MemberRoleChangeResult,
  type MemberRolePage,
  type MemberRolesAdapter,
  type RolePermission,
  type RolesAdapter,
  type ServerMemberPage,
  type ServerMemberRef,
  RoleError,
} from '../index';

it('exports the minimal member capability alongside unchanged catalog/create requirements', () => {
  expectTypeOf<ReturnType<typeof createGatewayRolesAdapter>>().toExtend<
    RolesAdapter & MemberRolesAdapter
  >();
  expectTypeOf<ServerMemberRef>().toEqualTypeOf<
    Readonly<{ membershipId: string; userId: string }>
  >();
  expectTypeOf<ServerMemberPage['accessVersion']>().toEqualTypeOf<string>();
  expectTypeOf<MemberRolePage['accessVersion']>().toEqualTypeOf<string>();
  expectTypeOf<
    MemberRoleChangeResult['accessVersion']
  >().toEqualTypeOf<string>();
  expectTypeOf<MemberPermissionPresentation['eligibility']>().toEqualTypeOf<
    Readonly<
      Record<
        Exclude<
          RolePermission,
          | 'administrator'
          | 'add_reactions'
          | 'mention_everyone'
          | 'manage_emojis'
        >,
        boolean
      > & { add_reactions?: boolean; mention_everyone?: boolean }
    >
  >();
  expectTypeOf<Parameters<typeof useMemberRoleAssignments>>().toEqualTypeOf<
    [string, string | null, MemberRolesAdapter]
  >();
  expectTypeOf<Parameters<typeof useRoleManagementMembers>>().toEqualTypeOf<
    [string, MemberRolesAdapter]
  >();
});

it('provides safe member-input and conflict/uncertainty feedback', () => {
  // Pair/cursor input failures must not direct the consumer to edit a role name.
  expect(new RoleError('invalid_input').message).not.toContain('nombre');
  for (const code of ['version_conflict', 'assignment_uncertain'] as const) {
    const error = new RoleError(code);
    expect(error.code).toBe(code);
    expect(error.message.length).toBeGreaterThan(20);
  }
});
