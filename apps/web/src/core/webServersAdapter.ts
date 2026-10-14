import {
  createGatewayServersAdapter,
  createGatewayNavigationLiveAdapter,
  getActiveSession,
} from '@discordia/shared';

export function createWebServersAdapter(apiBaseUrl: string) {
  return createGatewayServersAdapter({
    apiBaseUrl,
    navigationLive: createGatewayNavigationLiveAdapter(apiBaseUrl),
    getAuthorization() {
      const session = getActiveSession();
      if (!session) return undefined;
      return {
        accessToken: session.accessToken,
        userId: session.identity.userId,
      };
    },
  });
}
