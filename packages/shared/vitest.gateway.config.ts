import { defineConfig } from 'vitest/config';

// This explicit suite fails on absent runtime inputs; ordinary tests exclude it.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/roles/gatewayRolesAdapter.gateway.test.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 30_000,
  },
});
