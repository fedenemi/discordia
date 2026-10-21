import { apiRequest } from '../../lib/api/client';
import { ApiError } from '../../lib/api/http';
import { isServerTimestamp, serverIdPattern } from './servers';

/** Match the backend's optional printable, single-line audit context. */
export function normalizeSuspensionReason(input: string): string | null {
  const reason = input.trim();
  if (
    Array.from(input).length > 500 ||
    input.includes('\0') ||
    /(?! )[\p{C}\p{Z}]/u.test(reason)
  )
    throw new ApiError(0, 'invalid_suspension_reason');
  return reason || null;
}

/**
 * Servers owns staff authorization, durable state, access fencing and audit.
 * Validate its acknowledgement against the reviewed target and requested state;
 * a malformed success is uncertain, never proof that the command rolled back.
 * Only the shared client's rejected-session renewal can replay automatically.
 */
export async function setServerSuspension(
  serverId: string,
  suspended: boolean,
  reason = '',
  signal?: AbortSignal,
): Promise<void> {
  if (!serverIdPattern.test(serverId)) throw new ApiError(0, 'invalid_server_id');
  const auditReason = suspended ? normalizeSuspensionReason(reason) : null;
  const value = await apiRequest(`/v1/servers/${serverId}/suspension`, {
    method: suspended ? 'POST' : 'DELETE',
    ...(suspended
      ? {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(auditReason ? { reason: auditReason } : {}),
        }
      : {}),
    signal,
  });
  if (!value || typeof value !== 'object') throw new ApiError(200, 'invalid_response');
  const body = value as Record<string, unknown>;
  if (
    body.server_id !== serverId ||
    body.suspended !== suspended ||
    !Number.isSafeInteger(body.access_version) ||
    (body.access_version as number) <= 0 ||
    !isServerTimestamp(body.acted_at)
  )
    throw new ApiError(200, 'invalid_response');
}

/** Never render upstream bodies or describe an uncertain result as a rollback. */
export function serverSuspensionMessage(error: unknown): string {
  if (!(error instanceof ApiError)) throw error;
  if (error.code === 'invalid_suspension_reason' || error.status === 422)
    return 'Check the server ID and use a printable, single-line reason of at most 500 characters.';
  if (error.status === 401)
    return 'Your session could not authorize this request. Sign in again.';
  if (error.status === 403)
    return 'Staff access is required to suspend or reactivate servers.';
  if (error.status === 404)
    return 'This server is no longer available. Refresh the directory.';
  if (error.status === 503)
    return 'The service is unavailable. The server state change was not confirmed. Refresh status before trying again.';
  return 'The server state change could not be confirmed; the request may have succeeded. Refresh status or confirm again only if you still want this change.';
}
