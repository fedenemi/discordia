import { apiRequest } from '../../lib/api/client';
import { ApiError } from '../../lib/api/http';

/** Reject paths or partial IDs before showing the target or building a Gateway URL. */
export function normalizeUserId(input: string): string {
  const userId = input.trim().toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(userId))
    throw new ApiError(0, 'invalid_user_id');
  return userId;
}

/**
 * Users owns staff authorization, audit and session invalidation. Its empty 204
 * confirms the command, including an already-suspended account. The shared client
 * may renew a Gateway-rejected session, but never retries an uncertain network
 * outcome. A caller must obtain a fresh confirmation before deliberately retrying.
 */
export async function suspendUser(input: string, signal?: AbortSignal): Promise<void> {
  const userId = normalizeUserId(input);
  const result = await apiRequest(`/v1/users/admin/${userId}/suspensions`, {
    method: 'POST',
    signal,
  });
  if (result !== undefined) throw new ApiError(200, 'invalid_response');
}

/** Never render server bodies; an unconfirmed result must not look like a rollback. */
export function suspensionMessage(error: unknown): string {
  if (!(error instanceof ApiError)) throw error;
  if (error.code === 'invalid_user_id' || error.status === 422)
    return 'Enter a complete user ID in UUID format.';
  if (error.status === 401)
    return 'Your session could not authorize this request. Sign in again.';
  if (error.status === 403) return 'You do not have permission to suspend accounts.';
  if (error.status === 404) return 'No account exists with this user ID.';
  if (error.status === 503)
    return 'The service is unavailable. Suspension was not confirmed.';
  return 'Suspension could not be confirmed; the request may have succeeded. Confirm again only if you still want to suspend this account.';
}
