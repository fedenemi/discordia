import { createGatewayTwoFactorAdapter } from '@discordia/shared';

import { loadMobileConfig } from './config';

export const mobileTwoFactorAdapter = createGatewayTwoFactorAdapter({
  apiBaseUrl: loadMobileConfig().apiBaseUrl,
});
