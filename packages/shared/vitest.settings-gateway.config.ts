import { defineConfig } from 'vitest/config';

// This explicit suite requires a disposable real Gateway; ordinary tests exclude it.
export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['vitest.settings-gateway.setup.mjs'],
    include: ['src/servers/settings.gateway.test.tsx'],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
