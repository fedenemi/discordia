import { createPersistentGatewaySession } from '@discordia/shared';

import { loadMobileConfig } from './config';
import { mobileSessionStorage } from './mobileSessionStorage';

const { apiBaseUrl } = loadMobileConfig();

export const mobileGatewaySession = createPersistentGatewaySession({
  apiBaseUrl,
  persistence: mobileSessionStorage,
});
