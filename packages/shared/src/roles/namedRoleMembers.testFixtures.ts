import { vi } from 'vitest';
import type { ProfileNamesReader } from '../profile/gatewayProfileNames';
import type { RoleMembersAdapter, RolesAdapter } from './roles';
import { member, role, secondRole } from './testFixtures';

export const thirdMember = {
  membershipId: '00000000-0000-4000-8000-000000001177',
  userId: '00000000-0000-4000-8000-000000000177',
};
export const memberName = 'Alex';
export const accountLabel = (userId: string) => `ID de cuenta: ${userId}`;
export const emptyMembers = 'Este rol no tiene miembros asignados';

export function memberService() {
  return {
    list: vi.fn<RolesAdapter['list']>().mockResolvedValue({
      roles: [role, secondRole],
      nextCursor: null,
    }),
    create: vi.fn<RolesAdapter['create']>().mockResolvedValue(role),
    selectDefault: vi
      .fn<RolesAdapter['selectDefault']>()
      .mockResolvedValue(role),
    replacePermissions: vi
      .fn<RolesAdapter['replacePermissions']>()
      .mockResolvedValue(role),
    delete: vi.fn<RolesAdapter['delete']>().mockResolvedValue(undefined),
    listMembers: vi.fn<RoleMembersAdapter['listMembers']>().mockResolvedValue({
      members: [member, thirdMember],
      nextCursor: null,
    }),
  } satisfies RolesAdapter & RoleMembersAdapter;
}

export function namesReader() {
  return vi.fn<ProfileNamesReader>().mockResolvedValue(
    new Map([
      [member.userId, memberName],
      [thirdMember.userId, memberName],
    ]),
  );
}
