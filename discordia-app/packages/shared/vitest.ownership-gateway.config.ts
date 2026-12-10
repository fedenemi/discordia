import { defineConfig } from 'vitest/config';

const mode = process.env.DISCORDIA_OWNERSHIP_TEST_MODE;
if (!mode || !['flow', 'invalid-session', 'unavailable'].includes(mode)) {
  throw new Error('Ownership Gateway suite requires an explicit valid mode.');
}

export default defineConfig({
  test: {
    environment: 'node',
    include: [
      'src/ownershipTransfers/gatewayOwnershipTransfersAdapter.gateway.test.ts',
    ],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 30_000,
  },
});
