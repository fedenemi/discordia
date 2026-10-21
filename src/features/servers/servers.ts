import { apiRequest } from '../../lib/api/client';
import { ApiError } from '../../lib/api/http';

export type ServerSummary = {
  id: string;
  name: string;
  memberCount: number;
  createdAt: string;
  suspendedAt: string | null;
};
export type ServerPage = { servers: ServerSummary[]; nextCursor: string | null };
export const serverIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const serverPageSize = 20;

/**
 * Read the staff directory, never the current user's membership navigation.
 * Search is a literal name prefix. Keep filtering and counting in Servers so a
 * browser page cannot masquerade as a complete platform-wide result.
 */
export async function listServers(
  q: string,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<ServerPage> {
  const query = new URLSearchParams({ limit: String(serverPageSize), q: q.trim() });
  if (cursor) query.set('cursor', cursor);
  return parsePage(await apiRequest(`/v1/servers/admin?${query}`, { signal }));
}

/** Validate consumed fields before rendering; TypeScript cannot validate HTTP JSON. */
function parsePage(value: unknown): ServerPage {
  if (!value || typeof value !== 'object') throw new ApiError(200, 'invalid_response');
  const body = value as Record<string, unknown>;
  if (
    !Array.isArray(body.servers) ||
    body.servers.length > serverPageSize ||
    !(
      body.next_cursor === null ||
      (typeof body.next_cursor === 'string' && serverIdPattern.test(body.next_cursor))
    )
  ) {
    throw new ApiError(200, 'invalid_response');
  }
  const servers = body.servers.map(parseServer);
  if (
    body.next_cursor !== null &&
    (servers.length === 0 || body.next_cursor !== servers.at(-1)?.id)
  ) {
    throw new ApiError(200, 'invalid_response');
  }
  return { servers, nextCursor: body.next_cursor as string | null };
}

function parseServer(value: unknown): ServerSummary {
  if (!value || typeof value !== 'object') throw new ApiError(200, 'invalid_response');
  const row = value as Record<string, unknown>;
  if (
    typeof row.id !== 'string' ||
    !serverIdPattern.test(row.id) ||
    typeof row.name !== 'string' ||
    !row.name.trim() ||
    !Number.isSafeInteger(row.member_count) ||
    (row.member_count as number) < 0 ||
    !isServerTimestamp(row.created_at) ||
    !(row.suspended_at === null || isServerTimestamp(row.suspended_at))
  ) {
    throw new ApiError(200, 'invalid_response');
  }
  return {
    id: row.id,
    name: row.name,
    memberCount: row.member_count as number,
    createdAt: row.created_at,
    suspendedAt: row.suspended_at,
  };
}

/** Require an explicit timezone for dates consumed from the Servers contract. */
export function isServerTimestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}
