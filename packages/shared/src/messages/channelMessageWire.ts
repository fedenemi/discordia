import { parseMessageAttachments } from './attachments';
import { parseMessageMentions } from './mentions';
import { validateChannelMessage, type ChannelMessage } from './channelMessages';
import { parseReactionHistory } from './channelReactionWire';

type MessageContext = Readonly<{
  serverId: string;
  channelId: string;
  userId: string;
}>;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function date(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function validIdentity(
  item: Record<string, unknown>,
  context: MessageContext,
): boolean {
  return (
    typeof item.id === 'string' &&
    item.server_id === context.serverId &&
    item.channel_id === context.channelId &&
    typeof item.author_id === 'string' &&
    typeof item.client_message_id === 'string' &&
    Number.isSafeInteger(item.sequence) &&
    (item.sequence as number) > 0 &&
    date(item.created_at)
  );
}

function validMutation(item: Record<string, unknown>): boolean {
  const attachments = parseMessageAttachments(item.attachments);
  if (!attachments) return false;
  const revision = item.revision === undefined ? 0 : item.revision;
  const edited = item.edited_at ?? null;
  const deleted = item.deleted_at ?? null;
  if (!Number.isSafeInteger(revision) || (revision as number) < 0) return false;
  if (edited !== null && !date(edited)) return false;
  if (deleted !== null && !date(deleted)) return false;
  if ((edited !== null || deleted !== null) !== (revision as number) > 0)
    return false;
  return deleted !== null
    ? item.content === null && attachments.length === 0
    : typeof item.content === 'string' &&
        !validateChannelMessage(item.content, attachments.length);
}

/**
 * Read the Communications mutation contract once for HTTP and WebSocket.
 * Legacy rows omit mutation fields; edited and deleted states must satisfy
 * the same revision/content invariants as the owning service's MessageResult.
 * Valid files may replace text on active rows; tombstones cannot retain files.
 */
export function parseChannelMessage(
  value: unknown,
  context: MessageContext,
): ChannelMessage | undefined {
  const item = record(value);
  if (!item || !validIdentity(item, context) || !validMutation(item))
    return undefined;
  const reactions = parseReactionHistory(item);
  if (!reactions) return undefined;
  const mentions = parseMessageMentions(item.mentions);
  if (!mentions || (item.deleted_at && mentions.length)) return undefined;
  return {
    ...reactions,
    mentions,
    attachments: parseMessageAttachments(item.attachments)!,
    id: item.id as string,
    serverId: context.serverId,
    channelId: context.channelId,
    authorId: item.author_id as string,
    clientMessageId: item.client_message_id as string,
    sequence: item.sequence as number,
    content: item.content as string | null,
    createdAt: item.created_at as string,
    revision: (item.revision ?? 0) as number,
    editedAt: (item.edited_at ?? null) as string | null,
    deletedAt: (item.deleted_at ?? null) as string | null,
    own: item.author_id === context.userId,
  };
}
