import { createGatewayProfileReader } from '@discordia/shared';

import { loadMobileConfig } from './config';

const { apiBaseUrl } = loadMobileConfig();

export const mobileProfileReader = createGatewayProfileReader(apiBaseUrl);
