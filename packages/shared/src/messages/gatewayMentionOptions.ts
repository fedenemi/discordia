import { getActiveSession } from '../auth/activeSession';
import { serverSessionKey } from '../servers/serverRetirement';
import { MENTION_UUID } from './mentions';
import {
  MentionOptionsError,
  parseMentionOptions,
  type MentionOptionsReader,
  type MentionOptionsRequest,
} from './mentionOptions';

/** Use only the public Gateway path and short-lived bearer. The deadline covers
 * body parsing too; logical-login and abort fencing also protect callers whose
 * fetch implementation ignores cancellation. No retry or profile call is hidden.
 */
export function createGatewayMentionOptionsReader(
  apiBaseUrl: string,
  fetcher: typeof fetch = globalThis.fetch,
): MentionOptionsReader {
  return async (request) => {
    if (
      !MENTION_UUID.test(request.serverId) ||
      !MENTION_UUID.test(request.channelId) ||
      !['user', 'role'].includes(request.kind) ||
      (request.limit !== undefined &&
        (!Number.isInteger(request.limit) ||
          request.limit < 1 ||
          request.limit > 50)) ||
      (request.cursor !== undefined &&
        (!request.cursor.length || request.cursor.length > 1024))
    )
      throw new MentionOptionsError('invalid');
    const url = new URL(
      `/api/v1/servers/${request.serverId}/channels/${request.channelId}/mention-options`,
      apiBaseUrl,
    );
    url.searchParams.set('kind', request.kind);
    url.searchParams.set('limit', String(request.limit ?? 50));
    if (request.cursor) url.searchParams.set('cursor', request.cursor);
    return readPage(url, request, fetcher);
  };
}

async function readPage(
  url: URL,
  request: MentionOptionsRequest,
  fetcher: typeof fetch,
) {
  const token = getActiveSession()?.accessToken;
  const login = serverSessionKey();
  if (!token || !login) throw new MentionOptionsError('session_expired');
  const controller = new AbortController();
  const abort = () => controller.abort();
  request.signal.addEventListener('abort', abort, { once: true });
  if (request.signal.aborted) abort();
  const timer = setTimeout(abort, 10_000);
  try {
    if (controller.signal.aborted) throw new MentionOptionsError('unavailable');
    const response = await fetcher(url.toString(), {
      method: 'GET',
      signal: controller.signal,
      cache: 'no-store',
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
    });
    if (serverSessionKey() !== login)
      throw new MentionOptionsError('session_expired');
    if (response.status === 401)
      throw new MentionOptionsError('session_expired');
    if (response.status === 403 || response.status === 404)
      throw new MentionOptionsError('forbidden');
    if (response.status === 422) throw new MentionOptionsError('invalid');
    if (response.status !== 200) throw new MentionOptionsError('unavailable');
    const page = parseMentionOptions(await response.json(), request);
    if (controller.signal.aborted) throw new MentionOptionsError('unavailable');
    if (serverSessionKey() !== login)
      throw new MentionOptionsError('session_expired');
    return page;
  } catch (error) {
    throw error instanceof MentionOptionsError
      ? error
      : new MentionOptionsError('unavailable');
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener('abort', abort);
  }
}
