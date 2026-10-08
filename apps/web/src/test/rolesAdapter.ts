import { vi } from 'vitest';
import type { RolesAdapter } from '@discordia/shared';
import { role } from '../../../../packages/shared/src/roles/testFixtures';

// Explicit test fixture for unrelated screens; production receives Gateway wiring.
export const testRolesAdapter: RolesAdapter = {
  list: vi.fn(async () => ({ roles: [], nextCursor: null })),
  create: vi.fn(async () => role),
  selectDefault: vi.fn(async () => role),
  delete: vi.fn(async () => {}),
  replacePermissions: vi.fn(async () => role),
};
