import { vi } from 'vitest';
import type {
  MemberRolesAdapter,
  ProfileNamesReader,
  RoleMembersAdapter,
  RolesAdapter,
} from '@discordia/shared';
import {
  assignmentPage,
  change,
  memberPage,
  otherMembershipId,
  presentation,
} from '../packages/shared/src/roles/memberRoleTestFixtures';
import { role, secondRole } from '../packages/shared/src/roles/testFixtures';

export { assignmentPage, change, presentation };
export {
  deferred,
  otherServerId,
  role,
  secondRole,
  serverId,
  session,
} from '../packages/shared/src/roles/testFixtures';
export const firstMember = memberPage.members[0];
export const secondMember = {
  membershipId: otherMembershipId,
  userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
};
export const roster = { ...memberPage, members: [firstMember, secondMember] };

/** Real Shared hooks consume these existing adapter boundaries. Only transport
 * is replaced; no fixture invents panel state, permissions, or mutation logic.
 */
export function panelFixture() {
  const adapter: RolesAdapter & MemberRolesAdapter = {
    list: vi
      .fn()
      .mockResolvedValue({ roles: [role, secondRole], nextCursor: null }),
    create: vi.fn(),
    replacePermissions: vi.fn(),
    selectDefault: vi.fn(),
    delete: vi.fn(),
    listMembers: vi.fn().mockResolvedValue(roster),
    readMemberRoles: vi
      .fn()
      .mockImplementation(async (serverId: string, membershipId: string) => ({
        ...assignmentPage,
        serverId,
        membershipId,
        userId:
          membershipId === firstMember.membershipId
            ? firstMember.userId
            : secondMember.userId,
      })),
    assignRole: vi
      .fn()
      .mockImplementation(
        async (serverId: string, membershipId: string, roleId: string) => ({
          ...change,
          serverId,
          membershipId,
          roleId,
        }),
      ),
    removeRole: vi
      .fn()
      .mockImplementation(
        async (serverId: string, membershipId: string, roleId: string) => ({
          ...change,
          serverId,
          membershipId,
          roleId,
          assigned: false,
        }),
      ),
  };
  const rolesAdapter: RolesAdapter & RoleMembersAdapter = {
    ...adapter,
    listMembers: vi.fn().mockResolvedValue({ members: [], nextCursor: null }),
  };
  const profileNamesReader = vi.fn<ProfileNamesReader>(
    async (ids) => new Map(ids.map((id) => [id, 'Alex'])),
  );
  return { adapter, rolesAdapter, profileNamesReader, onClose: vi.fn() };
}
export type PanelFixture = ReturnType<typeof panelFixture>;
