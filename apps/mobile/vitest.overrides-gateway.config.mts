import { defineConfig } from 'vitest/config';

// Explicit runtime suite: ordinary tests neither skip nor fake its provider.
export default defineConfig({
  test: {
    setupFiles: ['./tests/motionSetup.ts'],
    include: ['src/features/servers/ChannelPermissionsPanel.gateway-acceptance.tsx'],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 30_000,
  },
});
