import { createGatewayInvitationRedemption } from '@discordia/shared';

import { loadMobileConfig } from './config';

export const mobileInvitationRedemption = createGatewayInvitationRedemption(
  loadMobileConfig().apiBaseUrl,
);
