import {
  createGatewayServersAdapter,
  createGatewayNavigationLiveAdapter,
  createGatewaySettingsLiveAdapter,
  getActiveSession,
} from '@discordia/shared';

export function createWebServersAdapter(apiBaseUrl: string) {
  return createGatewayServersAdapter({
    apiBaseUrl,
    navigationLive: createGatewayNavigationLiveAdapter(apiBaseUrl),
    settingsLive: createGatewaySettingsLiveAdapter(apiBaseUrl),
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
