import { ServerError } from './servers';

export type ServerMembership = Readonly<{
  serverId: string;
  membershipId: string;
  isOwner: boolean;
}>;

export type MembershipAdapter = Readonly<{
  current(
    serverId: string,
    signal: AbortSignal,
  ): Promise<ServerMembership | null>;
  leave(
    serverId: string,
    membershipId: string,
    signal: AbortSignal,
  ): Promise<void>;
}>;

export const OWNER_DEPARTURE_MESSAGE =
  'Para salir, primero tenés que completar la transferencia de propiedad o eliminar el servidor.';

export class MembershipOwnerError extends ServerError {
  constructor() {
    super(OWNER_DEPARTURE_MESSAGE);
  }
}

const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;

/** Reuse the Servers adapter's current Gateway authorization. A membership ID is
 * a mutation target, never identity supplied by the client. Bound the complete
 * response read and propagate cancellation; aborting a DELETE cannot undo commit.
 */
export function createGatewayMembershipAdapter(
  serversUrl: string,
  authorizedFetch: (url: string, init: RequestInit) => Promise<Response>,
): MembershipAdapter {
  return {
    current(serverId, signal) {
      return membershipRequest(
        authorizedFetch,
        serversUrl,
        `${encodeURIComponent(serverId)}/membership`,
        'GET',
        signal,
        async (response) => {
          if (response.status === 404) return null;
          if (response.status !== 200)
            throw membershipFailure(response.status, false);
          return parseMembership(await response.json(), serverId);
        },
      );
    },
    leave(serverId, membershipId, signal) {
      return membershipRequest(
        authorizedFetch,
        serversUrl,
        `${encodeURIComponent(serverId)}/membership/${encodeURIComponent(membershipId)}`,
        'DELETE',
        signal,
        async (response) => {
          if (response.status === 409) throw new MembershipOwnerError();
          if (response.status !== 204)
            throw membershipFailure(response.status, true);
        },
      );
    },
  };
}

async function membershipRequest<T>(
  authorizedFetch: (url: string, init: RequestInit) => Promise<Response>,
  serversUrl: string,
  path: string,
  method: string,
  signal: AbortSignal,
  read: (response: Response) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener('abort', cancel, { once: true });
  if (signal.aborted) cancel();
  const timer = setTimeout(cancel, 15_000);
  try {
    const response = await authorizedFetch(`${serversUrl}/${path}`, {
      method,
      signal: controller.signal,
      cache: 'no-store',
    });
    const result = await read(response);
    if (controller.signal.aborted)
      throw new Error('Retired membership request');
    return result;
  } catch (error) {
    if (error instanceof ServerError) throw error;
    throw new ServerError(
      'No pudimos comprobar la membresía. Intentá nuevamente.',
      method === 'DELETE',
    );
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

function membershipFailure(status: number, mutation: boolean): ServerError {
  if (status === 401 || status === 403)
    return new ServerError(
      'No pudimos autorizar la operación. Revisá tu sesión.',
      false,
      true,
    );
  return new ServerError(
    'No pudimos completar la operación. Comprobá tu membresía antes de intentar salir de nuevo.',
    mutation,
  );
}

/** Do not accept another server, a missing incarnation or a truthy owner hint. */
function parseMembership(value: unknown, serverId: string): ServerMembership {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('server_id' in value) ||
    value.server_id !== serverId ||
    !('membership_id' in value) ||
    typeof value.membership_id !== 'string' ||
    !uuid.test(value.membership_id) ||
    !('is_owner' in value) ||
    typeof value.is_owner !== 'boolean'
  )
    throw new ServerError('El servidor devolvió una membresía inesperada.');
  return {
    serverId,
    membershipId: value.membership_id,
    isOwner: value.is_owner,
  };
}
