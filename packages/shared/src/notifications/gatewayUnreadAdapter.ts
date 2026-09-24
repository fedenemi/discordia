import { getActiveSession } from '../auth/activeSession';
import {
  UnreadError,
  type ServerUnreadSnapshot,
  type UnreadAdapter,
} from './unread';

const REQUEST_TIMEOUT_MS = 15_000;
const canonicalUuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseSnapshot(
  value: unknown,
  expectedServerId: string,
): ServerUnreadSnapshot {
  if (
    !isRecord(value) ||
    value.server_id !== expectedServerId ||
    typeof value.has_unread !== 'boolean' ||
    !Array.isArray(value.unread_channel_ids) ||
    !value.unread_channel_ids.every(
      (id) => typeof id === 'string' && canonicalUuid.test(id),
    )
  ) {
    throw new UnreadError('unexpected_response');
  }
  const unreadChannelIds = value.unread_channel_ids as string[];
  if (
    new Set(unreadChannelIds).size !== unreadChannelIds.length ||
    value.has_unread !== unreadChannelIds.length > 0 ||
    unreadChannelIds.some(
      (id, index) =>
        index > 0 && unreadChannelIds[index - 1].localeCompare(id) > 0,
    )
  ) {
    throw new UnreadError('unexpected_response');
  }
  return {
    serverId: expectedServerId,
    hasUnread: value.has_unread,
    unreadChannelIds,
  };
}

function responseError(status: number): UnreadError {
  if (status === 401) return new UnreadError('session_expired');
  if (status === 403 || status === 404) return new UnreadError('unavailable');
  if (status === 429 || status === 503)
    return new UnreadError('service_unavailable');
  return new UnreadError('unexpected_response');
}

function requireSession(expected?: { userId: string; sessionId: string }) {
  const session = getActiveSession();
  if (
    !session ||
    (expected &&
      (session.identity.userId !== expected.userId ||
        session.identity.sessionId !== expected.sessionId))
  ) {
    throw new UnreadError('session_expired');
  }
  return session;
}

export function createGatewayUnreadAdapter({
  apiBaseUrl,
  fetch: fetcher = globalThis.fetch,
}: {
  apiBaseUrl: string;
  fetch?: typeof fetch;
}): UnreadAdapter {
  const base = `${apiBaseUrl.replace(/\/$/, '')}/api/v1/notifications/servers`;
  return {
    async readServer(serverId, signal) {
      const session = requireSession();
      const controller = new AbortController();
      const cancel = () => controller.abort();
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
      const timeout = setTimeout(cancel, REQUEST_TIMEOUT_MS);
      try {
        controller.signal.throwIfAborted();
        const response = await fetcher(
          `${base}/${encodeURIComponent(serverId)}/unread`,
          {
            method: 'GET',
            signal: controller.signal,
            cache: 'no-store',
            headers: {
              Accept: 'application/json',
              Authorization: `Bearer ${session.accessToken}`,
            },
          },
        );
        requireSession(session.identity);
        if (response.status !== 200) throw responseError(response.status);
        let value: unknown;
        try {
          value = await response.json();
        } catch {
          throw new UnreadError('unexpected_response');
        }
        controller.signal.throwIfAborted();
        requireSession(session.identity);
        return parseSnapshot(value, serverId);
      } catch (error) {
        requireSession(session.identity);
        if (error instanceof UnreadError) throw error;
        throw new UnreadError('network_error');
      } finally {
        clearTimeout(timeout);
        signal.removeEventListener('abort', cancel);
      }
    },
  };
}
