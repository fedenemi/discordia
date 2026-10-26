import { defineConfig } from 'vitest/config';

const suite = process.env.DISCORDIA_ROLE_TEST_SUITE ?? 'catalog';
if (!['catalog', 'members', 'overrides'].includes(suite)) {
  throw new Error('Role Gateway suite must be catalog, members or overrides.');
}

// This explicit suite fails on absent runtime inputs; ordinary tests exclude it.
export default defineConfig({
  test: {
    environment: 'node',
    include:
      suite === 'overrides'
        ? ['src/roles/gatewayChannelRoleOverridesAdapter.gateway.test.ts']
        : suite === 'members'
          ? [
              'src/roles/gatewayRoleMembersAdapter.gateway.test.ts',
              'src/roles/useNamedRoleMembers.gateway.test.ts',
            ]
          : ['src/roles/gatewayRolesAdapter.gateway.test.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 30_000,
  },
});
