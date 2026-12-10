import { defineConfig } from 'vitest/config';

if (
  !process.env.DISCORDIA_SEARCH_FIXTURE ||
  !process.env.DISCORDIA_SEARCH_GATEWAY
)
  throw new Error(
    'Use scripts/assert-message-search-gateway.sh for isolated search acceptance.',
  );

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/messages/messageSearch.gateway.test.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
  },
});
