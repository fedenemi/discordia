import { createGatewayInvitationsAdapter } from '@discordia/shared';

import { loadMobileConfig } from './config';

const { apiBaseUrl } = loadMobileConfig();

export const mobileInvitationsAdapter = createGatewayInvitationsAdapter({
  apiBaseUrl,
});
