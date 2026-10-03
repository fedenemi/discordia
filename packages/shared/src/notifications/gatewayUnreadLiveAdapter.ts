import { createGatewayUnreadLiveConnector } from './gatewayUnreadLiveConnection';
import { secureUuid, type SocketFactory } from './gatewayUnreadLiveProtocol';
import type { UnreadLiveAdapter } from './unreadLive';

/** Creates the browser WebSocket adapter with the gateway's authenticated subprotocol. */
export function createGatewayUnreadLiveAdapter(
  apiBaseUrl: string,
  openSocket: SocketFactory = (url, token) =>
    new WebSocket(url, ['discordia.auth.v1', `discordia.jwt.${token}`]),
  createId: () => string = secureUuid,
): UnreadLiveAdapter {
  return createGatewayUnreadLiveConnector(apiBaseUrl, openSocket, createId);
}
