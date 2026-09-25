import type { AuthenticatedSession } from '../auth/gatewaySessionClient';
import {
  ChannelMessagesError,
  type ChannelHistoryPage,
  type ChannelHistoryRequest,
  type ChannelMessage,
} from './channelMessages';

function unavailable(): ChannelMessagesError {
  return new ChannelMessagesError(
    'No pudimos cargar el historial.',
    'unavailable',
  );
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function parseMessage(
  value: unknown,
  request: ChannelHistoryRequest,
  userId: string,
): ChannelMessage {
  const item = record(value);
  if (
    !item ||
    typeof item.id !== 'string' ||
    item.server_id !== request.serverId ||
    item.channel_id !== request.channelId ||
    typeof item.author_id !== 'string' ||
    typeof item.client_message_id !== 'string' ||
    !Number.isSafeInteger(item.sequence) ||
    (item.sequence as number) < 1 ||
    typeof item.content !== 'string' ||
    typeof item.created_at !== 'string'
  )
    throw unavailable();
  return {
    id: item.id,
    serverId: request.serverId,
    channelId: request.channelId,
    authorId: item.author_id,
    clientMessageId: item.client_message_id,
    sequence: item.sequence as number,
    content: item.content,
    createdAt: item.created_at,
    own: item.author_id === userId,
  };
}

function parsePage(
  value: unknown,
  request: ChannelHistoryRequest,
  userId: string,
): ChannelHistoryPage {
  const page = record(value);
  if (
    !page ||
    !Array.isArray(page.items) ||
    typeof page.has_more !== 'boolean'
  ) {
    throw unavailable();
  }
  const messages = page.items.map((item) =>
    parseMessage(item, request, userId),
  );
  if (
    messages.some(
      (item, index) =>
        index > 0 && item.sequence <= messages[index - 1].sequence,
    )
  ) {
    throw unavailable();
  }
  const cursor = page.next_cursor;
  if (
    (page.has_more &&
      (!Number.isSafeInteger(cursor) || cursor !== messages[0]?.sequence)) ||
    (!page.has_more && cursor !== null)
  )
    throw unavailable();
  return {
    messages,
    ...(page.has_more ? { nextCursor: cursor as number } : {}),
  };
}

/** Read only the authorized Communications history route through Gateway. */
export function createGatewayChannelHistory(
  apiBaseUrl: string,
  session: () => AuthenticatedSession | undefined,
  fetchImplementation: typeof fetch = fetch,
) {
  return async (
    request: ChannelHistoryRequest,
  ): Promise<ChannelHistoryPage> => {
    const active = session();
    if (!active)
      throw new ChannelMessagesError('La sesión terminó.', 'connection');
    const url = new URL(
      `/api/v1/messages/channels/${encodeURIComponent(request.channelId)}`,
      apiBaseUrl,
    );
    if (request.before !== undefined)
      url.searchParams.set('before', String(request.before));
    if (request.limit !== undefined)
      url.searchParams.set('limit', String(request.limit));
    let response: Response;
    try {
      response = await fetchImplementation(url.toString(), {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${active.accessToken}`,
        },
      });
    } catch {
      throw unavailable();
    }
    if (response.status === 401)
      throw new ChannelMessagesError('La sesión terminó.', 'connection');
    if (response.status === 403)
      throw new ChannelMessagesError('No tenés permiso.', 'forbidden');
    if (response.status !== 200) throw unavailable();
    try {
      return parsePage(await response.json(), request, active.identity.userId);
    } catch {
      throw unavailable();
    }
  };
}
