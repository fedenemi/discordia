/** Gateway transport for the distinct owner operation; staff DELETE is unchanged. */
import {
  normalizeDeletionConfirmation,
  parseServerDeletionOperation,
  isDeletionServerId,
  ServerDeletionError,
  type ServerDeletionAdapter,
} from './serverDeletion';

type AuthorizedFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Reuse the enclosing Servers adapter's current authorization. Bound the whole
 * response, including decoding, even if a fetch/body implementation ignores abort.
 * Once POST begins, an unknown response is never proof that no mutation happened.
 */
export function createGatewayServerDeletionAdapter(
  serversUrl: string,
  fetch: AuthorizedFetch,
): ServerDeletionAdapter {
  return {
    confirm(serverId, input, signal) {
      if (
        typeof input?.confirmServerName !== 'string' ||
        normalizeDeletionConfirmation(input.confirmServerName) === null ||
        !isDeletionServerId(serverId)
      ) {
        return Promise.reject(new ServerDeletionError('invalid_confirmation'));
      }
      return deletionRequest(
        fetch,
        `${serversUrl}/${encodeURIComponent(serverId)}/deletion`,
        signal,
        input.confirmServerName,
      );
    },
    status(serverId, signal) {
      if (!isDeletionServerId(serverId))
        return Promise.reject(new ServerDeletionError('recovery_unavailable'));
      return deletionRequest(
        fetch,
        `${serversUrl}/${encodeURIComponent(serverId)}/deletion`,
        signal,
      );
    },
  };
}

async function deletionRequest(
  fetch: AuthorizedFetch,
  url: string,
  signal: AbortSignal,
  confirmation?: string,
) {
  const mutation = confirmation !== undefined;
  const fallback = mutation ? 'outcome_uncertain' : 'recovery_unavailable';
  const controller = new AbortController();
  let rejectAbort!: (error: ServerDeletionError) => void;
  const aborted = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });
  const cancel = () => {
    controller.abort();
    rejectAbort(new ServerDeletionError(fallback));
  };
  signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, 15_000);
  try {
    if (signal.aborted) throw new ServerDeletionError(fallback);
    const read = async () => {
      const response = await fetch(url, {
        method: mutation ? 'POST' : 'GET',
        cache: 'no-store',
        signal: controller.signal,
        ...(mutation
          ? {
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ confirm_server_name: confirmation }),
            }
          : {}),
      });
      if (response.status !== (mutation ? 202 : 200))
        throw await responseFailure(response, mutation);
      return parseServerDeletionOperation(
        await response.json(),
        decodeURIComponent(url.split('/').at(-2)!),
      );
    };
    return await Promise.race([read(), aborted]);
  } catch (error) {
    if (error instanceof ServerDeletionError) throw error;
    throw new ServerDeletionError(fallback);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

/** Only recognized domain responses prove rejection. Unrecognized POST errors
 * remain uncertain; never surface response bodies or provider exceptions.
 */
async function responseFailure(
  response: Response,
  mutation: boolean,
): Promise<ServerDeletionError> {
  if (response.status === 401)
    return new ServerDeletionError('session_expired');
  if (!mutation) return new ServerDeletionError('recovery_unavailable');
  if (response.status === 422)
    return new ServerDeletionError('invalid_confirmation');
  const value: unknown = await response.json();
  const detail =
    value && typeof value === 'object' && 'detail' in value
      ? value.detail
      : undefined;
  if (response.status === 403 && detail === 'Current owner required')
    return new ServerDeletionError('owner_required');
  if (
    response.status === 404 &&
    (detail === 'Server not found' || detail === 'Server deletion not found')
  )
    return new ServerDeletionError('server_unavailable');
  if (
    response.status === 409 &&
    detail === 'Server name confirmation does not match'
  )
    return new ServerDeletionError('invalid_confirmation');
  return new ServerDeletionError('outcome_uncertain');
}
