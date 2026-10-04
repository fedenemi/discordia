import { createGatewayChannelMessagesAdapter } from '@discordia/shared';

/**
 * Browser WebSocket cannot attach Authorization. Gateway accepts the fixed
 * protocol and the current short-lived JWT, strips the credential before
 * proxying, and selects only discordia.auth.v1. Never place a token in the URL
 * or log the offered protocols; use TLS outside loopback development.
 */
export function openBrowserSocket(url: string, accessToken: string): WebSocket {
  return new WebSocket(url, [
    'discordia.auth.v1',
    `discordia.jwt.${accessToken}`,
  ]);
}

export function createWebChannelMessagesAdapter(apiBaseUrl: string) {
  return createGatewayChannelMessagesAdapter(apiBaseUrl, openBrowserSocket);
}
