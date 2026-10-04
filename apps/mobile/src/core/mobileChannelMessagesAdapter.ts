import { createGatewayChannelMessagesAdapter } from '@discordia/shared';
import { loadMobileConfig } from './config';

type NativeWebSocketConstructor = new (
  url: string,
  protocols?: string | string[] | null,
  options?: { headers: Record<string, string> },
) => WebSocket;

/** Native handshakes carry the in-memory bearer in a header, never in the URL. */
export function openNativeSocket(url: string, accessToken: string): WebSocket {
  const NativeWebSocket = globalThis.WebSocket as unknown as NativeWebSocketConstructor;
  return new NativeWebSocket(url, [], {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

const { apiBaseUrl } = loadMobileConfig();
export const mobileChannelMessagesAdapter = createGatewayChannelMessagesAdapter(
  apiBaseUrl,
  openNativeSocket,
);
