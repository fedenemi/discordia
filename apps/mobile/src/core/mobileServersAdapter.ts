import { createGatewayServersAdapter, getActiveSession } from '@discordia/shared';
import { loadMobileConfig } from './config';

const { apiBaseUrl } = loadMobileConfig();

export const mobileServersAdapter = createGatewayServersAdapter({
  apiBaseUrl,
  getAuthorization() {
    const session = getActiveSession();
    if (!session) return undefined;
    return {
      accessToken: session.accessToken,
      userId: session.identity.userId,
    };
  },
});
