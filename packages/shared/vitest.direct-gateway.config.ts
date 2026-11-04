import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/directMessages/direct.gateway.test.ts'],
    maxWorkers: 1,
  },
});
