import { createGatewayUserBlocksAdapter } from '@discordia/shared';
import { loadMobileConfig } from './config';

const { apiBaseUrl } = loadMobileConfig();

export const mobileUserBlocksAdapter = createGatewayUserBlocksAdapter({
  apiBaseUrl,
});
