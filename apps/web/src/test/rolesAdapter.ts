import { vi } from 'vitest';
import type { RoleMembersAdapter, RolesAdapter } from '@discordia/shared';
import { role } from '../../../../packages/shared/src/roles/testFixtures';

// Explicit test fixture for unrelated screens; production receives Gateway wiring.
export const testRolesAdapter: RolesAdapter & RoleMembersAdapter = {
  list: vi.fn(async () => ({ roles: [], nextCursor: null })),
  create: vi.fn(async () => role),
  selectDefault: vi.fn(async () => role),
  delete: vi.fn(async () => {}),
  replacePermissions: vi.fn(async () => role),
  listMembers: vi.fn(async () => ({ members: [], nextCursor: null })),
};
