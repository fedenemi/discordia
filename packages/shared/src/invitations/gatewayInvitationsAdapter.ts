import { getActiveSession } from '../auth/activeSession';
import {
  InvitationError,
  type CreatedInvitation,
  type Invitation,
  type InvitationPage,
  type InvitationsAdapter,
} from './invitations';

const PAGE_SIZE = 20;
const REQUEST_TIMEOUT_MS = 15_000;
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value);
}

function isTimestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /(Z|[+-]\d{2}:\d{2})$/i.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function invalidResponse(): never {
  throw new InvitationError('unexpected_response');
}

/** Copy only metadata fields: list state must never retain an upstream bearer. */
function parseInvitation(value: unknown, serverId: string): Invitation {
  if (
    !isRecord(value) ||
    !isId(value.id) ||
    value.server_id !== serverId ||
    !isId(value.created_by_user_id) ||
    !isTimestamp(value.created_at) ||
    !(value.expires_at === null || isTimestamp(value.expires_at)) ||
    !(value.revoked_at === null || isTimestamp(value.revoked_at)) ||
    !(
      value.max_uses === null ||
      (Number.isInteger(value.max_uses) &&
        Number(value.max_uses) > 0 &&
        Number(value.max_uses) <= 2_147_483_647)
    ) ||
    !Number.isInteger(value.use_count) ||
    Number(value.use_count) < 0 ||
    (value.max_uses !== null &&
      Number(value.use_count) > Number(value.max_uses))
  )
    return invalidResponse();
  return {
    id: value.id,
    serverId,
    createdByUserId: value.created_by_user_id,
    createdAt: value.created_at,
    expiresAt: value.expires_at,
    revokedAt: value.revoked_at,
    maxUses: value.max_uses as number | null,
    useCount: value.use_count as number,
  };
}

/** Preserve the configured landing URL; never rebuild it from the browser origin.
 * Its fragment is a secret. Reject executable schemes or credentials even when
 * they arrive in a nominally successful response; do not include it in errors.
 */
function parseInviteUrl(value: unknown): string {
  if (typeof value !== 'string') return invalidResponse();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return invalidResponse();
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) ||
    url.username ||
    url.password ||
    url.search ||
    !/^#token=[\w-]{43}$/.test(url.hash)
  )
    return invalidResponse();
  return value;
}

function parseCreated(value: unknown, serverId: string): CreatedInvitation {
  if (!isRecord(value)) return invalidResponse();
  return {
    invitation: parseInvitation(value.invitation, serverId),
    inviteUrl: parseInviteUrl(value.invite_url),
  };
}

function parsePage(value: unknown, serverId: string): InvitationPage {
  if (
    !isRecord(value) ||
    !Array.isArray(value.invitations) ||
    value.invitations.length > PAGE_SIZE ||
    !(value.next_cursor === null || isId(value.next_cursor))
  )
    return invalidResponse();
  const invitations = value.invitations.map((row) =>
    parseInvitation(row, serverId),
  );
  if (new Set(invitations.map((row) => row.id)).size !== invitations.length)
    return invalidResponse();
  if (
    value.next_cursor !== null &&
    value.next_cursor !== invitations.at(-1)?.id
  )
    return invalidResponse();
  return { invitations, nextCursor: value.next_cursor };
}

function responseError(status: number, creating: boolean): InvitationError {
  if (status === 401) return new InvitationError('session_expired');
  if (status === 403 || status === 404)
    return new InvitationError('unavailable');
  if (status === 422) return new InvitationError('invalid_input');
  if (creating && status >= 500)
    return new InvitationError('creation_uncertain');
  if (status === 429 || status === 503)
    return new InvitationError('service_unavailable');
  return new InvitationError(
    creating ? 'creation_uncertain' : 'unexpected_response',
  );
}

/** Identify a login by user/session IDs, not the rotating access-token string.
 * This rejects late results after logout or re-login without disrupting refresh.
 */
function requireSession(expected?: { userId: string; sessionId: string }) {
  const session = getActiveSession();
  if (
    !session ||
    (expected &&
      (session.identity.userId !== expected.userId ||
        session.identity.sessionId !== expected.sessionId))
  ) {
    throw new InvitationError('session_expired');
  }
  return session;
}

type Request = {
  path: string;
  method: 'GET' | 'POST' | 'DELETE';
  signal: AbortSignal;
  body?: unknown;
};

/** One bounded attempt, with cancellation and no automatic command replay.
 * Check `.aborted` before fetch and after parsing because React Native may not
 * implement `AbortSignal.throwIfAborted()`. Cancellation cannot roll back a
 * committed creation, so its result remains uncertain; recheck the login before
 * returning any response.
 */
async function request(
  fetcher: typeof fetch,
  url: string,
  input: Request,
): Promise<unknown> {
  const session = requireSession();
  const controller = new AbortController();
  const cancel = () => controller.abort();
  input.signal.addEventListener('abort', cancel, { once: true });
  if (input.signal.aborted) cancel();
  const timeout = setTimeout(cancel, REQUEST_TIMEOUT_MS);
  try {
    if (controller.signal.aborted) throw new Error('Request aborted');
    const response = await fetcher(url + input.path, {
      method: input.method,
      signal: controller.signal,
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${session.accessToken}`,
        ...(input.body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(input.body ? { body: JSON.stringify(input.body) } : {}),
    });
    requireSession(session.identity);
    const success =
      input.method === 'POST' ? 201 : input.method === 'DELETE' ? 204 : 200;
    if (response.status !== success)
      throw responseError(response.status, input.method === 'POST');
    const value: unknown =
      response.status === 204 ? undefined : await response.json();
    if (controller.signal.aborted) throw new Error('Request aborted');
    requireSession(session.identity);
    return value;
  } catch (error) {
    requireSession(session.identity);
    if (error instanceof InvitationError) throw error;
    throw new InvitationError(
      input.method === 'POST' ? 'creation_uncertain' : 'network_error',
    );
  } finally {
    clearTimeout(timeout);
    input.signal.removeEventListener('abort', cancel);
  }
}

/** A separate invitation adapter keeps one-time secrets out of the server cache.
 * Authentication reuses the same in-memory session as the existing server adapter;
 * community permissions remain entirely in Servers, including non-discoverable 404s.
 */
export function createGatewayInvitationsAdapter({
  apiBaseUrl,
  fetch: fetcher = globalThis.fetch,
}: {
  apiBaseUrl: string;
  fetch?: typeof fetch;
}): InvitationsAdapter {
  const base = `${apiBaseUrl.replace(/\/$/, '')}/api/v1/servers`;
  const path = (id: string) => `/${encodeURIComponent(id)}/invitations`;
  return {
    async list(serverId, cursor, signal) {
      const query = `?limit=${PAGE_SIZE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      return parsePage(
        await request(fetcher, base, {
          path: path(serverId) + query,
          method: 'GET',
          signal,
        }),
        serverId,
      );
    },
    async create(serverId, input, signal) {
      const result = await request(fetcher, base, {
        path: path(serverId),
        method: 'POST',
        signal,
        body: { expires_at: input.expiresAt, max_uses: input.maxUses },
      });
      try {
        return parseCreated(result, serverId);
      } catch {
        throw new InvitationError('creation_uncertain');
      }
    },
    async revoke(serverId, id, signal) {
      await request(fetcher, base, {
        path: `${path(serverId)}/${encodeURIComponent(id)}`,
        method: 'DELETE',
        signal,
      });
    },
  };
}
