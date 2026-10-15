import { getActiveSession } from '../auth/activeSession';
import {
  OwnershipTransferError,
  parseOwnershipTransfer,
  type OwnershipTransfersAdapter,
} from './ownershipTransfers';

const TIMEOUT_MS = 15_000;

type Options = Readonly<{ apiBaseUrl: string; fetch?: typeof fetch }>;

function transferError(status: number, body: unknown, mutation: boolean) {
  if (status === 401) return new OwnershipTransferError('session_expired');
  if (status === 403) return new OwnershipTransferError('forbidden');
  if (status === 404) return new OwnershipTransferError('unavailable');
  if (status === 422) return new OwnershipTransferError('invalid_input');
  if (status === 409 && mutation) {
    const detail =
      typeof body === 'object' && body !== null && 'detail' in body
        ? String(body.detail).toLowerCase()
        : '';
    if (detail.includes('already resolved'))
      return new OwnershipTransferError('already_resolved');
    if (detail.includes('no longer actionable'))
      return new OwnershipTransferError('not_actionable');
    return new OwnershipTransferError('pending_conflict');
  }
  return new OwnershipTransferError(
    mutation ? 'uncertain' : 'service_unavailable',
  );
}

/** Build the sole client boundary for the DIS-210 ownership contract. A command
 * is sent once and has a bounded wait: retrying a timed-out POST or PUT could
 * create or resolve state that Servers already committed, so reconciliation is
 * deliberately left to the caller.
 */
export function createGatewayOwnershipTransfersAdapter({
  apiBaseUrl,
  fetch: fetchImplementation = globalThis.fetch,
}: Options): OwnershipTransfersAdapter {
  const serversUrl = `${apiBaseUrl.replace(/\/$/, '')}/api/v1/servers`;

  async function request(
    path: string,
    init: RequestInit,
    signal: AbortSignal,
    mutation: boolean,
  ) {
    const session = getActiveSession();
    if (!session) throw new OwnershipTransferError('session_expired');
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    const timeout = globalThis.setTimeout(abort, TIMEOUT_MS);
    try {
      const response = await fetchImplementation(`${serversUrl}${path}`, {
        ...init,
        cache: 'no-store',
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
          ...init.headers,
        },
      });
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        body = undefined;
      }
      return { response, body };
    } catch {
      throw new OwnershipTransferError(
        mutation ? 'uncertain' : 'service_unavailable',
      );
    } finally {
      globalThis.clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
    }
  }

  return {
    async pending(serverId, signal) {
      const { response, body } = await request(
        `/${encodeURIComponent(serverId)}/ownership-transfers/pending`,
        { method: 'GET' },
        signal,
        false,
      );
      // Servers intentionally hides non-visible pending rows behind 404; never
      // distinguish that case in the client or turn it into a probing signal.
      if (response.status === 404) return null;
      if (response.status !== 200)
        throw transferError(response.status, body, false);
      return parseOwnershipTransfer(body);
    },
    async propose(serverId, targetMembershipId, signal) {
      const { response, body } = await request(
        `/${encodeURIComponent(serverId)}/ownership-transfers`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ target_membership_id: targetMembershipId }),
        },
        signal,
        true,
      );
      if (response.status !== 201 && response.status !== 200)
        throw transferError(response.status, body, true);
      try {
        return parseOwnershipTransfer(body);
      } catch {
        throw new OwnershipTransferError('uncertain');
      }
    },
    async resolve(serverId, transferId, decision, signal) {
      const { response, body } = await request(
        `/${encodeURIComponent(serverId)}/ownership-transfers/${encodeURIComponent(transferId)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ decision }),
        },
        signal,
        true,
      );
      if (response.status !== 200)
        throw transferError(response.status, body, true);
      try {
        return parseOwnershipTransfer(body);
      } catch {
        throw new OwnershipTransferError('uncertain');
      }
    },
  };
}
