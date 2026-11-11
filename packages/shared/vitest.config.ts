import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    exclude: [
      'src/directMessages/direct.gateway.test.ts',
      'src/privateCalls/privateCalls.gateway.test.ts',
      'src/messages/messageSearch.gateway.test.ts',
      'src/messages/attachments.gateway.test.ts',
      ...configDefaults.exclude,
      'src/servers/settings.gateway.test.tsx',
      'src/servers/forbiddenWords.gateway.test.ts',
      'src/roles/gatewayRolesAdapter.gateway.test.ts',
      'src/roles/gatewayChannelRoleOverridesAdapter.gateway.test.ts',
      'src/roles/gatewayRoleMembersAdapter.gateway.test.ts',
      'src/roles/useNamedRoleMembers.gateway.test.ts',
      'src/ownershipTransfers/gatewayOwnershipTransfersAdapter.gateway.test.ts',
    ],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/directMessages/direct.gateway.test.ts',
        'src/privateCalls/privateCalls.gateway.test.ts',
        'src/index.ts',
        'src/messages/attachments.gateway.test.ts',
        'src/messages/attachments.test-support.ts',
        'src/roles/testFixtures.ts',
        'src/roles/namedRoleMembers.testFixtures.ts',
        'src/moderation/testFixtures.ts',
        'src/ownershipTransfers/testFixtures.ts',
      ],
      thresholds: { statements: 70, branches: 70, functions: 70, lines: 70 },
    },
  },
});
