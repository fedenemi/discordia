import { createGatewayPasswordRecovery } from '@discordia/shared';

import { loadMobileConfig } from './config';

const { apiBaseUrl } = loadMobileConfig();

export const mobilePasswordRecovery = createGatewayPasswordRecovery(apiBaseUrl);
