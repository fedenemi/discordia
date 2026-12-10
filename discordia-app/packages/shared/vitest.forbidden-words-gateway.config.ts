import { defineConfig } from 'vitest/config';

// Explicit opt-in: the runner creates a disposable Gateway and all provider dependencies.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/servers/forbiddenWords.gateway.test.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
  },
});
