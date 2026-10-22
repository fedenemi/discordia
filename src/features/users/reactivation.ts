import { apiRequest } from '../../lib/api/client';
import { ApiError } from '../../lib/api/http';
import { normalizeUserId } from './suspension';

/**
 * Restore the account through Users without issuing or reviving credentials.
 * An empty 204 confirms the command, including an already-active account. The
 * shared client alone owns renewal after Gateway rejection; uncertain transport
 * outcomes require deliberate confirmation by the caller before another attempt.
 */
export async function reactivateUser(input: string, signal?: AbortSignal): Promise<void> {
  const userId = normalizeUserId(input);
  const result = await apiRequest(`/v1/users/admin/${userId}/reactivations`, {
    method: 'POST',
    signal,
  });
  if (result !== undefined) throw new ApiError(200, 'invalid_response');
}

/** Keep upstream bodies private and never present an unknown outcome as a rollback. */
export function reactivationMessage(error: unknown): string {
  if (!(error instanceof ApiError)) throw error;
  if (error.code === 'invalid_user_id' || error.status === 422)
    return 'The account ID is invalid. Refresh users and select the account again.';
  if (error.status === 401)
    return 'Your session could not authorize this request. Sign in again.';
  if (error.status === 403) return 'You do not have permission to reactivate accounts.';
  if (error.status === 404) return 'No account exists with this user ID.';
  if (error.status === 503)
    return 'The service is unavailable. Reactivation was not confirmed.';
  return 'Reactivation could not be confirmed; the request may have succeeded. Confirm again only if you still want to reactivate this account.';
}
