import { getActiveSession } from '../auth/activeSession';
import {
  isSearchUuid,
  MessageSearchError,
  normalizeMessageSearch,
  type MessageSearchReader,
  type MessageSearchRequest,
} from './messageSearch';
import { parseMessageSearchPage } from './messageSearchWire';

/** Read with the current short-lived bearer only through Gateway. The deadline
 * covers headers and body, allowing Communications' fifteen-second admission
 * budget. External cancellation retires both reads; no retry is implicit.
 */
async function readPage(
  url: URL,
  request: MessageSearchRequest,
  fetcher: typeof fetch,
) {
  const session = getActiveSession();
  if (!session) throw new MessageSearchError('session_expired');
  const controller = new AbortController();
  const abort = () => controller.abort();
  request.signal.addEventListener('abort', abort, { once: true });
  if (request.signal.aborted) abort();
  const timer = setTimeout(abort, 20_000);
  try {
    const response = await fetcher(url.toString(), {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${session.accessToken}`,
      },
      cache: 'no-store',
    });
    if (response.status === 401)
      throw new MessageSearchError('session_expired');
    if (response.status === 403) throw new MessageSearchError('forbidden');
    if (response.status === 422) throw new MessageSearchError('invalid');
    if (response.status !== 200) throw new MessageSearchError('unavailable');
    const page = parseMessageSearchPage(await response.json(), request);
    if (controller.signal.aborted) throw new MessageSearchError('unavailable');
    return page;
  } catch (failure) {
    if (failure instanceof MessageSearchError) throw failure;
    throw new MessageSearchError('unavailable');
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener('abort', abort);
  }
}

export function createGatewayMessageSearchReader(
  apiBaseUrl: string,
  fetcher: typeof fetch = fetch,
): MessageSearchReader {
  return (request) => {
    const criteria = normalizeMessageSearch(
      request.text ?? '',
      request.authorId ?? '',
    );
    if (
      !isSearchUuid(request.serverId) ||
      (request.limit !== undefined &&
        (!Number.isInteger(request.limit) ||
          request.limit < 1 ||
          request.limit > 100)) ||
      (request.cursor !== undefined &&
        (!request.cursor.length || request.cursor.length > 2048))
    )
      throw new MessageSearchError('invalid');
    const normalized = { ...request, ...criteria };
    const url = new URL(
      `/api/v1/messages/servers/${encodeURIComponent(request.serverId)}/search`,
      apiBaseUrl,
    );
    if (criteria.text) url.searchParams.set('q', criteria.text);
    if (criteria.authorId) url.searchParams.set('author_id', criteria.authorId);
    url.searchParams.set('limit', String(request.limit ?? 50));
    if (request.cursor) url.searchParams.set('cursor', request.cursor);
    return readPage(url, normalized, fetcher);
  };
}
