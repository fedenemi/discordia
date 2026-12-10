import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/messages/attachments.gateway.test.ts'],
    maxWorkers: 1,
  },
});
