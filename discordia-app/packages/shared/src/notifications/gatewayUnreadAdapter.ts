import { parseNotificationMentionState } from './notificationMentions';
import { parseNotificationAlertState } from './notificationMutes';
import { getActiveSession } from '../auth/activeSession';
import {
  UnreadError,
  type ServerUnreadSnapshot,
  type UnreadAdapter,
} from './unread';

const SNAPSHOT_TIMEOUT_MS = 4_000;
const WRITE_TIMEOUT_MS = 15_000;
const MAX_SNAPSHOT_BYTES = 512 * 1024;
const MAX_UNREAD_CHANNELS = 10_000;
const canonicalUuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function assertNotAborted(signal: AbortSignal) {
  if (signal.aborted) throw new UnreadError('network_error');
}

function utf8Length(value: string) {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const point = value.codePointAt(index)!;
    if (point > 0xffff) index += 1;
    bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
  }
  return bytes;
}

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
    value.unread_channel_ids.length > MAX_UNREAD_CHANNELS ||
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
  const alertState = parseNotificationAlertState(value.alert_state);
  const mentionState = parseNotificationMentionState(
    value.mention_state,
    unreadChannelIds,
    alertState,
  );
  return {
    ...(mentionState ? { mentionState } : {}),
    serverId: expectedServerId,
    hasUnread: value.has_unread,
    unreadChannelIds,
    ...(alertState ? { alertState } : {}),
  };
}

async function parseSnapshotBody(
  response: Response,
  signal: AbortSignal,
): Promise<unknown> {
  try {
    const advertisedLength = response.headers.get('Content-Length');
    if (
      advertisedLength !== null &&
      Number(advertisedLength) > MAX_SNAPSHOT_BYTES
    ) {
      throw new UnreadError('unexpected_response');
    }
    const body = await response.text();
    if (utf8Length(body) > MAX_SNAPSHOT_BYTES) {
      throw new UnreadError('unexpected_response');
    }
    return JSON.parse(body) as unknown;
  } catch (error) {
    if (signal.aborted) throw new UnreadError('network_error');
    if (error instanceof UnreadError) throw error;
    throw new UnreadError('unexpected_response');
  }
}

function responseError(status: number): UnreadError {
  if (status === 401) return new UnreadError('session_expired');
  if (status === 403 || status === 404) return new UnreadError('unavailable');
  if (status === 429 || status === 503)
    return new UnreadError('service_unavailable');
  if (status === 409) return new UnreadError('read_conflict');
  return new UnreadError('unexpected_response');
}

function parseProgress(value: unknown, serverId: string, channelId: string) {
  if (
    !isRecord(value) ||
    value.server_id !== serverId ||
    value.channel_id !== channelId ||
    typeof value.read_sequence !== 'string' ||
    !/^[1-9][0-9]*$/.test(value.read_sequence)
  ) {
    throw new UnreadError('unexpected_response');
  }
  const sequence = Number(value.read_sequence);
  if (!Number.isSafeInteger(sequence)) {
    throw new UnreadError('unexpected_response');
  }
  return sequence;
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

function requestFailure(
  error: unknown,
  startedWith: ReturnType<typeof requireSession>,
) {
  const current = requireSession(startedWith.identity);
  if (error instanceof UnreadError) {
    if (
      error.code === 'session_expired' &&
      current.accessToken !== startedWith.accessToken
    ) {
      return new UnreadError('network_error');
    }
    return error;
  }
  return new UnreadError('network_error');
}

export function createGatewayUnreadAdapter({
  apiBaseUrl,
  fetch: fetcher = globalThis.fetch,
}: {
  apiBaseUrl: string;
  fetch?: typeof fetch;
}): UnreadAdapter {
  const base = `${apiBaseUrl.replace(/\/$/, '')}/api/v1/notifications/servers`;
  const root = `${apiBaseUrl.replace(/\/$/, '')}/api/v1/notifications`;
  /** Each request uses the current in-memory access token. The identity check after
   * I/O prevents a late response from another login from changing this UI.
   * The backend alone authorizes access and advances persisted progress.
   */
  async function request(
    path: string,
    method: 'PUT' | 'POST',
    signal: AbortSignal,
    body?: string,
  ) {
    const session = requireSession();
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    const timeout = setTimeout(cancel, WRITE_TIMEOUT_MS);
    try {
      assertNotAborted(controller.signal);
      const response = await fetcher(path, {
        method,
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body } : {}),
      });
      requireSession(session.identity);
      if (response.status !== (method === 'PUT' ? 200 : 204)) {
        throw responseError(response.status);
      }
      let value: unknown;
      if (method === 'PUT') {
        try {
          value = await parseSnapshotBody(response, controller.signal);
        } catch {
          throw new UnreadError('unexpected_response');
        }
      }
      assertNotAborted(controller.signal);
      requireSession(session.identity);
      return value;
    } catch (error) {
      throw requestFailure(error, session);
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
    }
  }
  return {
    async readServer(serverId, signal) {
      const session = requireSession();
      const controller = new AbortController();
      const cancel = () => controller.abort();
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
      const timeout = setTimeout(cancel, SNAPSHOT_TIMEOUT_MS);
      try {
        assertNotAborted(controller.signal);
        const response = await fetcher(
          `${base}/${encodeURIComponent(serverId)}/unread?include_alert_state=true&include_mentions=true`,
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
        const value = await parseSnapshotBody(response, controller.signal);
        assertNotAborted(controller.signal);
        requireSession(session.identity);
        return parseSnapshot(value, serverId);
      } catch (error) {
        throw requestFailure(error, session);
      } finally {
        clearTimeout(timeout);
        signal.removeEventListener('abort', cancel);
      }
    },
    async setPreference(serverId, channelId, mode, signal) {
      const scope =
        `${base}/${encodeURIComponent(serverId)}` +
        (channelId ? `/channels/${encodeURIComponent(channelId)}` : '');
      const value = await request(
        `${scope}/preference`,
        'PUT',
        signal,
        JSON.stringify({ mode }),
      );
      const state = parseNotificationAlertState(value);
      if (!state?.preferences) throw new UnreadError('unexpected_response');
    },
    async markChannel(serverId, channelId, sequence, signal) {
      if (!Number.isSafeInteger(sequence) || sequence < 1) {
        throw new UnreadError('unexpected_response');
      }
      const value = await request(
        `${base}/${encodeURIComponent(serverId)}/channels/${encodeURIComponent(channelId)}/read-progress`,
        'PUT',
        signal,
        JSON.stringify({ sequence: String(sequence) }),
      );
      return parseProgress(value, serverId, channelId);
    },
    async setMute(serverId, channelId, muted, signal) {
      const path = channelId
        ? `${base}/${encodeURIComponent(serverId)}/channels/${encodeURIComponent(channelId)}/mute`
        : `${base}/${encodeURIComponent(serverId)}/mute`;
      const value = await request(
        path,
        'PUT',
        signal,
        JSON.stringify({ muted }),
      );
      if (!parseNotificationAlertState(value))
        throw new UnreadError('unexpected_response');
    },
    async markAll(signal) {
      await request(`${root}/read-all`, 'POST', signal);
    },
  };
}
