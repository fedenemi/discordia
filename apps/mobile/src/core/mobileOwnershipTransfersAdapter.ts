import { createGatewayOwnershipTransfersAdapter } from '@discordia/shared';
import { loadMobileConfig } from './config';

const { apiBaseUrl } = loadMobileConfig();

// Shared reads the active native session per operation, avoiding a stale token
// when Expo restores or renews a login after this module has loaded.
export const mobileOwnershipTransfersAdapter = createGatewayOwnershipTransfersAdapter({
  apiBaseUrl,
});
