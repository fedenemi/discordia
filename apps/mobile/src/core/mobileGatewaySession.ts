import {
  createGatewayProfileReader,
  createPersistentGatewaySession,
} from '@discordia/shared';

import { loadMobileConfig } from './config';
import { mobileSessionStorage } from './mobileSessionStorage';

const { apiBaseUrl } = loadMobileConfig();
const mobileProfileReader = createGatewayProfileReader(apiBaseUrl);

export const mobileGatewaySession = createPersistentGatewaySession({
  apiBaseUrl,
  persistence: mobileSessionStorage,
  profileReader: mobileProfileReader,
});
