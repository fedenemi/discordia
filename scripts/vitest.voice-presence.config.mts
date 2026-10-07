import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['scripts/voicePresence.runtime.test.ts'],
    testTimeout: 120_000,
  },
});
