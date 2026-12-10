import { apiRequest } from '../../lib/api/client';
import { ApiError } from '../../lib/api/http';

export type ServerDeletionOperation = {
  serverId: string;
  deletionEventId: string;
  accessVersion: number;
  status: 'pending' | 'completed';
  requestedAt: string;
  completedAt: string | null;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const dateTime = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value) &&
  Number.isFinite(Date.parse(value));

/**
 * Servers owns staff authorization, the terminal fence and consumer receipts.
 * Repeating the exact confirmed command reads the same durable operation; only
 * an accepted operation may be checked without a new destructive confirmation.
 * An uncertain initial response must be retried deliberately by the caller.
 */
export async function deleteServer(
  serverId: string,
  confirmation: string,
  signal?: AbortSignal,
  previous?: ServerDeletionOperation,
): Promise<ServerDeletionOperation> {
  if (!uuid.test(serverId)) throw new ApiError(0, 'invalid_server_id');
  const result = await apiRequest(`/v1/servers/${serverId}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm_server_name: confirmation.trim() }),
    signal,
  });
  return parseOperation(result, serverId, previous);
}

/** Never turn a different operation or an inconsistent completion into success. */
function parseOperation(
  value: unknown,
  serverId: string,
  previous?: ServerDeletionOperation,
): ServerDeletionOperation {
  if (!value || typeof value !== 'object') throw new ApiError(202, 'invalid_response');
  const row = value as Record<string, unknown>;
  if (
    row.server_id !== serverId ||
    typeof row.deletion_event_id !== 'string' ||
    !uuid.test(row.deletion_event_id) ||
    !Number.isSafeInteger(row.access_version) ||
    (row.access_version as number) <= 0 ||
    !dateTime(row.requested_at) ||
    !(row.status === 'pending' || row.status === 'completed') ||
    (row.status === 'pending'
      ? row.completed_at !== null
      : !dateTime(row.completed_at) ||
        Date.parse(row.completed_at) < Date.parse(row.requested_at)) ||
    (previous &&
      (row.deletion_event_id !== previous.deletionEventId ||
        row.access_version !== previous.accessVersion ||
        row.requested_at !== previous.requestedAt ||
        (previous.status === 'completed' && row.status !== 'completed')))
  )
    throw new ApiError(202, 'invalid_response');
  return {
    serverId,
    deletionEventId: row.deletion_event_id,
    accessVersion: row.access_version as number,
    status: row.status,
    requestedAt: row.requested_at,
    completedAt: row.completed_at as string | null,
  };
}

/** Expected failures use fixed copy, never an upstream body or a rollback claim. */
export function deletionMessage(error: unknown, accepted: boolean): string {
  if (!(error instanceof ApiError)) throw error;
  if (accepted)
    return 'Deletion was accepted, but its latest status could not be confirmed. Check again later.';
  if (error.status === 401)
    return 'Your session could not authorize deletion. Sign in again.';
  if (error.status === 403) return 'Staff access is required to delete servers.';
  if (error.status === 404)
    return 'This server is no longer available. Refresh the list before selecting another target.';
  if (error.status === 409)
    return 'The server name no longer matches. Cancel and refresh the list before confirming again.';
  if (error.status === 422)
    return 'The confirmation is invalid. Check the exact server name.';
  return 'Deletion could not be confirmed; the request may have succeeded. Confirm again only if you still want to delete this server.';
}
