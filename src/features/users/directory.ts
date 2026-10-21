import { apiRequest } from '../../lib/api/client';
import { ApiError } from '../../lib/api/http';

export type UserStatus = 'active' | 'suspended';
export type UserFilters = { q: string; status: UserStatus | '' };
export type UserSummary = {
  id: string;
  email: string;
  name: string;
  status: UserStatus;
  created_at: string;
};
export type UserPage = { users: UserSummary[]; next_cursor: string | null };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Users searches a literal email OR name prefix and combines it with account state.
 * The cursor belongs to those exact filters. Keep reads bounded and use the shared
 * client so this feature cannot invent its own session renewal or staff authority.
 */
export async function listUsers(
  filters: UserFilters,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<UserPage> {
  const query = new URLSearchParams({ limit: '50' });
  if (filters.q.trim()) query.set('q', filters.q.trim());
  if (filters.status) query.set('status', filters.status);
  if (cursor) query.set('cursor', cursor);
  const result = await apiRequest(`/v1/users/admin?${query}`, { signal });
  return parseUserPage(result);
}

/** Validate the consumed projection before rendering; never retain other backend fields. */
function parseUserPage(value: unknown): UserPage {
  if (!value || typeof value !== 'object') throw new ApiError(200, 'invalid_response');
  const body = value as Record<string, unknown>;
  if (
    !Array.isArray(body.users) ||
    body.users.length > 50 ||
    !(
      body.next_cursor === null ||
      (typeof body.next_cursor === 'string' && uuid.test(body.next_cursor))
    )
  )
    throw new ApiError(200, 'invalid_response');
  const users = body.users.map(parseUser);
  if (body.next_cursor !== null && body.next_cursor !== users.at(-1)?.id)
    throw new ApiError(200, 'invalid_response');
  return { users, next_cursor: body.next_cursor };
}

function parseUser(value: unknown): UserSummary {
  if (!value || typeof value !== 'object') throw new ApiError(200, 'invalid_response');
  const user = value as Record<string, unknown>;
  if (
    typeof user.id !== 'string' ||
    !uuid.test(user.id) ||
    typeof user.email !== 'string' ||
    typeof user.name !== 'string' ||
    (user.status !== 'active' && user.status !== 'suspended') ||
    typeof user.created_at !== 'string' ||
    !/T.*(Z|[+-]\d{2}:\d{2})$/i.test(user.created_at) ||
    !Number.isFinite(Date.parse(user.created_at))
  )
    throw new ApiError(200, 'invalid_response');
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    status: user.status,
    created_at: user.created_at,
  };
}

/** Upstream bodies can contain private details; only safe local messages reach staff. */
export function directoryMessage(error: unknown, cursor: string | null): string {
  if (!(error instanceof ApiError)) throw error;
  if (error.status === 401)
    return 'Your session could not authorize this request. Sign in again.';
  if (error.status === 403) return 'You do not have permission to list users.';
  if (error.status === 422 && cursor)
    return 'This page is no longer available. Restart from the first page.';
  if (error.status === 422) return 'Check the search and account status, then try again.';
  return 'Users could not be loaded. Try again.';
}
