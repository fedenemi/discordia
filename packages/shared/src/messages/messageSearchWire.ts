import { parseMessageAttachments } from './attachments';
import { validateChannelMessage } from './channelMessages';
import {
  isSearchUuid,
  MessageSearchError,
  type MessageSearchItem,
  type MessageSearchPage,
  type MessageSearchRequest,
} from './messageSearch';

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new MessageSearchError('unavailable');
  return value as Record<string, unknown>;
}

function date(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(
      value,
    ) &&
    Number.isFinite(Date.parse(value))
  );
}

/** Search rows intentionally omit delivery IDs and tombstones. Do not route
 * them through the history parser or manufacture a deliverable ChannelMessage.
 * Scope and author checks reject a malformed or cross-scope success response.
 */
function parseItem(
  value: unknown,
  request: MessageSearchRequest,
): MessageSearchItem {
  const row = record(value);
  const attachments = parseMessageAttachments(row.attachments);
  if (
    !isSearchUuid(row.id) ||
    row.server_id !== request.serverId ||
    !isSearchUuid(row.channel_id) ||
    !isSearchUuid(row.author_id) ||
    (request.authorId && row.author_id !== request.authorId) ||
    typeof row.content !== 'string' ||
    !attachments ||
    validateChannelMessage(row.content, attachments.length) ||
    !date(row.created_at) ||
    (row.edited_at !== null && !date(row.edited_at)) ||
    !Number.isSafeInteger(row.revision) ||
    (row.revision as number) < 0 ||
    (row.revision as number) > 0 !== (row.edited_at !== null) ||
    !Number.isSafeInteger(row.sequence) ||
    (row.sequence as number) < 1
  )
    throw new MessageSearchError('unavailable');
  return {
    id: row.id,
    serverId: request.serverId,
    channelId: row.channel_id,
    authorId: row.author_id,
    content: row.content,
    attachments,
    createdAt: row.created_at,
    editedAt: row.edited_at as string | null,
    revision: row.revision as number,
    sequence: row.sequence as number,
  };
}

/** Validate one descending page and the opaque cursor's envelope, never decode
 * the server-owned position. Sequence numbers cannot order different channels.
 */
export function parseMessageSearchPage(
  value: unknown,
  request: MessageSearchRequest,
): MessageSearchPage {
  const page = record(value);
  if (
    !Array.isArray(page.items) ||
    page.items.length > (request.limit ?? 50) ||
    typeof page.has_more !== 'boolean'
  )
    throw new MessageSearchError('unavailable');
  const items = page.items.map((item) => parseItem(item, request));
  const cursor = page.next_cursor;
  const invalidOrder = items.some(
    (item, i) =>
      i > 0 &&
      (Date.parse(item.createdAt) > Date.parse(items[i - 1].createdAt) ||
        (Date.parse(item.createdAt) === Date.parse(items[i - 1].createdAt) &&
          item.id >= items[i - 1].id)),
  );
  if (
    invalidOrder ||
    new Set(items.map((item) => item.id)).size !== items.length ||
    (page.has_more
      ? !items.length ||
        typeof cursor !== 'string' ||
        !cursor.length ||
        cursor.length > 2048 ||
        cursor === request.cursor
      : cursor !== null)
  )
    throw new MessageSearchError('unavailable');
  return { items, nextCursor: cursor as string | null };
}
