import { createGatewayVoicePresenceAdapter } from '@discordia/shared';
import { openBrowserSocket } from './webChannelMessagesAdapter';

export function createWebVoicePresenceAdapter(apiBaseUrl: string) {
  return createGatewayVoicePresenceAdapter(apiBaseUrl, openBrowserSocket);
}
