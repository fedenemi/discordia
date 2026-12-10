import { parseChannelMessage } from './channelMessageWire';
import type { AuthenticatedSession } from '../auth/gatewaySessionClient';
import {
  ChannelMessagesError,
  type ChannelHistoryPage,
  type ChannelHistoryRequest,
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
    parseChannelMessage(item, { ...request, userId }),
  );
  if (messages.some((item) => !item || item.deletedAt)) throw unavailable();
  const active = messages.filter((item) => item !== undefined);
  if (
    active.some(
      (item, index) => index > 0 && item.sequence <= active[index - 1].sequence,
    )
  ) {
    throw unavailable();
  }
  const cursor = page.next_cursor;
  if (
    (page.has_more &&
      (!Number.isSafeInteger(cursor) || cursor !== active[0]?.sequence)) ||
    (!page.has_more && cursor !== null)
  )
    throw unavailable();
  return {
    messages: active,
    ...(page.has_more ? { nextCursor: cursor as number } : {}),
  };
}

/** Abort the response and body read after a bounded wait or route cancellation. */
async function readHistoryPage(
  url: URL,
  active: AuthenticatedSession,
  request: ChannelHistoryRequest,
  fetchImplementation: typeof fetch,
): Promise<ChannelHistoryPage> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  request.signal?.addEventListener('abort', abort, { once: true });
  if (request.signal?.aborted) controller.abort();
  const timer = setTimeout(abort, 10_000);
  try {
    const response = await fetchImplementation(url.toString(), {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${active.accessToken}`,
      },
    });
    if (response.status === 401)
      throw new ChannelMessagesError('La sesión terminó.', 'connection');
    if (response.status === 403)
      throw new ChannelMessagesError('No tenés permiso.', 'forbidden');
    if (response.status !== 200) throw unavailable();
    return parsePage(await response.json(), request, active.identity.userId);
  } catch (failure) {
    if (failure instanceof ChannelMessagesError) throw failure;
    throw unavailable();
  } finally {
    clearTimeout(timer);
    request.signal?.removeEventListener('abort', abort);
  }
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
    return readHistoryPage(url, active, request, fetchImplementation);
  };
}
