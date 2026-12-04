import { getActiveSession } from '../auth/activeSession';
import { createGatewayProfileSummariesReader } from './gatewayProfileNames';
import {
  PublicProfileError,
  isPublicProfileId,
  parseMutualServersPage,
  parsePublicProfile,
  type PublicProfileAdapter,
} from './publicProfile';
import { readPublicProfileBody } from './publicProfileBody';

type Transport = { root: string; fetcher: typeof fetch };
function captureLogin(signal: AbortSignal) {
  const session = getActiveSession();
  const userId = session?.identity.userId,
    sessionId = session?.identity.sessionId;
  const check = () => {
    const current = getActiveSession()?.identity;
    if (
      !session?.accessToken ||
      signal.aborted ||
      userId !== current?.userId ||
      sessionId !== current?.sessionId
    )
      throw new PublicProfileError('unavailable');
  };
  check();
  return { token: session!.accessToken, check };
}
async function fetchValue(
  transport: Transport,
  path: string,
  token: string,
  signal: AbortSignal,
) {
  // Call fetch without a transport receiver: native browser fetch rejects that object.
  const fetcher = transport.fetcher;
  const response = await fetcher(`${transport.root}${path}`, {
    method: 'GET',
    cache: 'no-store',
    signal,
    headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
  });
  if (response.status !== 200)
    throw new PublicProfileError(
      response.status === 404
        ? 'not_found'
        : response.status === 422
          ? 'cursor_expired'
          : 'unavailable',
    );
  return readPublicProfileBody(response, signal);
}
/** Capture primitive login IDs, not a mutable session object. The deadline also
 * rejects transports that ignore abort; late results cannot reach the view. */
async function read(
  transport: Transport,
  path: string,
  signal: AbortSignal,
): Promise<unknown> {
  const login = captureLogin(signal),
    controller = new AbortController();
  let rejectRead!: (reason: PublicProfileError) => void;
  const stopped = new Promise<never>((_resolve, reject) => {
    rejectRead = reject;
  });
  const cancel = () => {
    controller.abort();
    rejectRead(new PublicProfileError('unavailable'));
  };
  signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, 8000);
  try {
    const value = await Promise.race([
      fetchValue(transport, path, login.token, controller.signal),
      stopped,
    ]);
    login.check();
    if (controller.signal.aborted) throw new PublicProfileError('unavailable');
    return value;
  } catch (error) {
    throw error instanceof PublicProfileError
      ? error
      : new PublicProfileError('unavailable');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}
function targetPath(target: string) {
  if (!isPublicProfileId(target))
    throw new PublicProfileError('unexpected_response');
  return target;
}
export function createGatewayPublicProfileAdapter({
  apiBaseUrl,
  fetch: fetcher = globalThis.fetch,
}: {
  apiBaseUrl: string;
  fetch?: typeof fetch;
}): PublicProfileAdapter {
  const transport = { root: apiBaseUrl.replace(/\/$/, ''), fetcher };
  const summaries = createGatewayProfileSummariesReader(apiBaseUrl, fetcher);
  return {
    async readCustomStatus(target, signal) {
      return (await summaries([target], signal)).get(target)?.customStatus;
    },
    async readProfile(target, signal) {
      return parsePublicProfile(
        await read(
          transport,
          `/api/v1/users/${targetPath(target)}/profile`,
          signal,
        ),
        target,
      );
    },
    async readMutualServers(target, cursor, signal) {
      if (cursor !== null && !isPublicProfileId(cursor))
        throw new PublicProfileError('unexpected_response');
      const query = `?limit=25${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      return parseMutualServersPage(
        await read(
          transport,
          `/api/v1/servers/mutual/${targetPath(target)}${query}`,
          signal,
        ),
      );
    },
  };
}
