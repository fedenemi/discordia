import { vi } from 'vitest';
import type {
  MemberRolesAdapter,
  ProfileNamesReader,
  RolesAdapter,
} from '@discordia/shared';
import { RoleError } from '@discordia/shared';
import {
  commonUserId,
  completeRosterPage,
  firstRosterPage,
  ownerMembershipId,
  ownerSession,
  ownerUserId,
  ownershipAdapter,
  pendingTransfer,
  replacementMembershipId,
  serverId,
  targetMembershipId,
  targetSession,
  targetUserId,
} from '../packages/shared/src/ownershipTransfers/testFixtures';

export {
  commonUserId,
  completeRosterPage,
  firstRosterPage,
  ownerMembershipId,
  ownerSession,
  ownerUserId,
  pendingTransfer,
  replacementMembershipId,
  serverId,
  targetMembershipId,
  targetSession,
  targetUserId,
};

export function ownershipPanelFixture() {
  const membersAdapter: RolesAdapter & MemberRolesAdapter = {
    list: vi.fn().mockResolvedValue({ roles: [], nextCursor: null }),
    create: vi.fn(),
    selectDefault: vi.fn(),
    replacePermissions: vi.fn(),
    delete: vi.fn(),
    listMembers: vi
      .fn<MemberRolesAdapter['listMembers']>()
      .mockResolvedValue(firstRosterPage),
    readMemberRoles: vi.fn(),
    assignRole: vi.fn(),
    removeRole: vi.fn(),
  };
  const profileNamesReader = vi.fn<ProfileNamesReader>(async (userIds) => {
    const names = new Map([
      [ownerUserId, 'Propietaria con un nombre muy largo para probar ajustes'],
      [targetUserId, 'Destinatario'],
      [commonUserId, 'Miembro común'],
    ]);
    return new Map(
      userIds.flatMap((userId) => {
        const name = names.get(userId);
        return name ? [[userId, name] as const] : [];
      }),
    );
  });
  return {
    ownerMembershipId,
    adapter: ownershipAdapter(),
    membersAdapter,
    profileNamesReader,
    refreshServer: vi.fn(async () => undefined),
    onClose: vi.fn(),
  };
}

export function denyRoster(fixture: OwnershipPanelFixture) {
  vi.mocked(fixture.membersAdapter.listMembers).mockRejectedValue(
    new RoleError('forbidden'),
  );
}

export type OwnershipPanelFixture = ReturnType<typeof ownershipPanelFixture>;
