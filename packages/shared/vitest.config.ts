import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    maxWorkers: 1,
    pool: 'vmForks',
    vmMemoryLimit: '1GB',
    exclude: [
      ...configDefaults.exclude,
      'src/roles/gatewayRolesAdapter.gateway.test.ts',
      'src/roles/gatewayRoleMembersAdapter.gateway.test.ts',
      'src/roles/useNamedRoleMembers.gateway.test.ts',
    ],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/index.ts',
        'src/roles/testFixtures.ts',
        'src/roles/namedRoleMembers.testFixtures.ts',
        'src/moderation/testFixtures.ts',
      ],
      thresholds: { statements: 70, branches: 70, functions: 70, lines: 70 },
    },
  },
});
