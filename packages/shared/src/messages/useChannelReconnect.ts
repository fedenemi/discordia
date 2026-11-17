import { useCallback, useEffect, useState } from 'react';
import { useLiveRefresh } from '../live/LiveGatewayProvider';
import type { ChannelConnectionStatus } from './channelMessages';

/**
 * Waits before each automatic reconnection of a channel socket. Five attempts
 * spread over about half a minute cover a Communications restart or a short
 * network drop; after that the failure is shown with a manual retry.
 */
export const CHANNEL_RECONNECT_DELAYS_MS: readonly number[] = [
  1_000, 2_000, 4_000, 8_000, 16_000,
];

/**
 * Events that can lift a denial or coincide with the session socket coming
 * back. They are cues only: the reconnection asks Communications, which asks
 * Servers, for the current decision.
 */
const ACCESS_EVENTS: readonly string[] = [
  'server.member.mute_updated',
  'server.member.roles_updated',
  'server.role.updated',
  'server.role.deleted',
  'server.navigation.changed',
];

type ChannelConnectionState = Readonly<{
  status: ChannelConnectionStatus;
  error: string;
  forbidden: boolean;
  /** The last terminal failure was a lost connection, not a refusal. */
  retryable: boolean;
  retry: () => void;
}>;

/**
 * Reconnect a channel socket without asking the user.
 *
 * A lost connection is retried with backoff and reported as `connecting`, so
 * the screen shows a reconnection in progress instead of an error with a
 * button. The manual retry is offered only once those attempts are spent. A
 * refusal (muted, lost access) is never retried on a timer, because repeating
 * a denied request at intervals would be polling; it is retried when a live
 * event says the member's access may have changed, or when the session socket
 * recovers and asks for a re-read. The reconnection resumes from the last
 * contiguous sequence the list already holds, so nothing is re-downloaded.
 */
export function useChannelReconnect(
  channel: ChannelConnectionState,
  serverId: string,
  destination: string,
  delays: readonly number[] = CHANNEL_RECONNECT_DELAYS_MS,
) {
  const [attempts, setAttempts] = useState(0);
  const { status, retry, forbidden, retryable } = channel;
  const terminal = status === 'error' || status === 'closed';
  const reconnecting =
    terminal && retryable && !forbidden && attempts < delays.length;

  useEffect(() => setAttempts(0), [destination]);
  useEffect(() => {
    if (status === 'connected') setAttempts(0);
  }, [status]);
  useEffect(() => {
    if (!reconnecting) return undefined;
    const timer = setTimeout(() => {
      setAttempts((value) => value + 1);
      retry();
    }, delays[attempts]);
    return () => clearTimeout(timer);
  }, [reconnecting, attempts, delays, retry]);

  const retryNow = useCallback(() => {
    setAttempts(0);
    retry();
  }, [retry]);
  useLiveRefresh(
    ACCESS_EVENTS,
    () => {
      if (terminal && !reconnecting && (forbidden || retryable)) retryNow();
    },
    serverId,
  );

  return {
    status: reconnecting ? ('connecting' as const) : status,
    error: reconnecting ? '' : channel.error,
    reconnecting,
    retry: retryNow,
  };
}
