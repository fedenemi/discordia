import { getActiveSession } from '../auth/activeSession';
import {
  UserBlockError,
  type UserBlock,
  type UserBlockPage,
  type UserBlocksAdapter,
} from './userBlocks';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const awareDate = /(?:Z|[+-]\d\d:\d\d)$/;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value));

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value);
}

function parseBlock(value: unknown): UserBlock {
  if (
    !isRecord(value) ||
    !isUuid(value.user_id) ||
    typeof value.blocked_at !== 'string' ||
    !awareDate.test(value.blocked_at) ||
    !Number.isFinite(Date.parse(value.blocked_at))
  )
    throw new UserBlockError('service_unavailable');
  return { userId: value.user_id, blockedAt: value.blocked_at };
}

function parsePage(value: unknown): UserBlockPage {
  if (
    !isRecord(value) ||
    !Array.isArray(value.blocks) ||
    value.blocks.length > 100 ||
    !(value.next_cursor === null || isUuid(value.next_cursor))
  )
    throw new UserBlockError('service_unavailable');
  const blocks = value.blocks.map(parseBlock);
  if (new Set(blocks.map(({ userId }) => userId)).size !== blocks.length)
    throw new UserBlockError('service_unavailable');
  if (value.next_cursor !== null && blocks.length === 0)
    throw new UserBlockError('service_unavailable');
  return { blocks, nextCursor: value.next_cursor };
}

function parseState(value: unknown): boolean {
  if (!isRecord(value) || typeof value.blocked !== 'boolean')
    throw new UserBlockError('service_unavailable');
  return value.blocked;
}

type Request = Readonly<{
  method?: 'DELETE' | 'PUT';
  path: string;
  signal: AbortSignal;
  cursor?: boolean;
}>;

function statusError(status: number, input: Request): UserBlockError {
  if (status === 401) return new UserBlockError('session_expired');
  if (status === 404) return new UserBlockError('target_not_found');
  if (status === 422)
    return new UserBlockError(
      input.cursor ? 'invalid_cursor' : 'invalid_target',
    );
  return new UserBlockError(input.method ? 'uncertain' : 'service_unavailable');
}

/** Bound both transport and body parsing. A replacement login retires the result,
 * while token renewal for the same logical session remains valid. Aborting a
 * dispatched write cannot prove that Users did not commit it, so it is uncertain.
 */
async function request(
  fetcher: typeof fetch,
  base: string,
  input: Request,
): Promise<unknown> {
  const session = getActiveSession();
  if (!session) throw new UserBlockError('session_expired');
  if (input.signal.aborted) throw new UserBlockError('cancelled');
  const controller = new AbortController();
  const write = Boolean(input.method);
  let rejectBoundary!: (error: UserBlockError) => void;
  const boundary = new Promise<never>((_resolve, reject) => {
    rejectBoundary = reject;
  });
  const abort = (code: 'cancelled' | 'service_unavailable') => {
    controller.abort();
    rejectBoundary(new UserBlockError(write ? 'uncertain' : code));
  };
  const cancelled = () => abort('cancelled');
  input.signal.addEventListener('abort', cancelled, { once: true });
  const timeout = setTimeout(() => abort('service_unavailable'), 15_000);
  try {
    const response = await Promise.race([
      fetcher(base + input.path, {
        method: input.method ?? 'GET',
        cache: 'no-store',
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
        },
      }),
      boundary,
    ]);
    const active = getActiveSession();
    if (
      active?.identity.userId !== session.identity.userId ||
      active.identity.sessionId !== session.identity.sessionId
    )
      throw new UserBlockError('session_expired');
    const expected = input.method ? 204 : 200;
    if (response.status !== expected) throw statusError(response.status, input);
    if (input.method) return undefined;
    return await Promise.race([response.json(), boundary]);
  } catch (error) {
    if (error instanceof UserBlockError) throw error;
    throw new UserBlockError(write ? 'uncertain' : 'service_unavailable');
  } finally {
    clearTimeout(timeout);
    input.signal.removeEventListener('abort', cancelled);
    controller.abort();
  }
}

/** Consume only the authenticated Users block API through Gateway. The adapter
 * stores no block relation and never accepts a caller-supplied blocker identity.
 */
export function createGatewayUserBlocksAdapter({
  apiBaseUrl,
  fetch: fetcher = globalThis.fetch,
}: Readonly<{ apiBaseUrl: string; fetch?: typeof fetch }>): UserBlocksAdapter {
  const base = `${apiBaseUrl.replace(/\/+$/, '')}/api/v1/users/me/blocks`;
  const targetPath = (userId: string) => {
    if (!isUuid(userId)) throw new UserBlockError('invalid_target');
    return `/${encodeURIComponent(userId)}`;
  };
  return {
    async list(cursor, signal) {
      if (cursor !== null && !isUuid(cursor))
        throw new UserBlockError('invalid_cursor');
      const suffix = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
      return parsePage(
        await request(fetcher, base, {
          path: `?limit=50${suffix}`,
          signal,
          cursor: cursor !== null,
        }),
      );
    },
    async state(userId, signal) {
      return parseState(
        await request(fetcher, base, { path: targetPath(userId), signal }),
      );
    },
    async block(userId, signal) {
      await request(fetcher, base, {
        path: targetPath(userId),
        method: 'PUT',
        signal,
      });
    },
    async unblock(userId, signal) {
      await request(fetcher, base, {
        path: targetPath(userId),
        method: 'DELETE',
        signal,
      });
    },
  };
}
