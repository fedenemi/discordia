import {
  MAX_MESSAGE_ATTACHMENT_BYTES,
  MAX_MESSAGE_ATTACHMENTS,
  MESSAGE_ATTACHMENT_TYPES,
  MessageAttachmentError,
  type ChannelMessage,
  type MessageAttachmentFile,
  type MessageAttachmentType,
} from '@discordia/shared';

/** Consecutive messages by one author within this window share a header. */
const GROUP_WINDOW_MS = 7 * 60 * 1000;

export type TimelineRow =
  | { kind: 'day'; key: string; label: string }
  | { kind: 'message'; key: string; message: ChannelMessage; compact: boolean };

const dayLabel = new Intl.DateTimeFormat('es-AR', { dateStyle: 'long' });
const clock = new Intl.DateTimeFormat('es-AR', { timeStyle: 'short' });
const stamp = new Intl.DateTimeFormat('es-AR', {
  dateStyle: 'short',
  timeStyle: 'short',
});

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/**
 * Turn the message list into display rows: a separator at each change of local
 * day, and a compact row (no avatar or name) for a message that continues the
 * previous author's burst. A deleted message never continues a burst, so its
 * tombstone keeps the author visible.
 */
export function buildTimeline(
  messages: readonly ChannelMessage[],
): TimelineRow[] {
  const rows: TimelineRow[] = [];
  let previous: ChannelMessage | undefined;
  for (const message of messages) {
    const at = new Date(message.createdAt);
    const before = previous && new Date(previous.createdAt);
    const sameDay = before !== undefined && dayKey(before) === dayKey(at);
    if (!sameDay) {
      rows.push({
        kind: 'day',
        key: `day-${dayKey(at)}`,
        label: dayLabel.format(at),
      });
    }
    const compact =
      sameDay &&
      previous!.authorId === message.authorId &&
      !previous!.deletedAt &&
      !message.deletedAt &&
      at.getTime() - before!.getTime() < GROUP_WINDOW_MS;
    rows.push({ kind: 'message', key: message.id, message, compact });
    previous = message;
  }
  return rows;
}

/** Time for a compact row's gutter. */
export function shortTime(iso: string): string {
  return clock.format(new Date(iso));
}

/** Date and time for a message header. */
export function fullTime(iso: string): string {
  return stamp.format(new Date(iso));
}

/** Human-readable size for a file chip. */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isAttachmentType(type: string): type is MessageAttachmentType {
  return (MESSAGE_ATTACHMENT_TYPES as readonly string[]).includes(type);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Read chosen, pasted or dropped files into the upload shape. The published
 * limits are checked here, before any byte crosses the Gateway, so the user
 * gets the reason immediately; the server still enforces them. The digest lets
 * the backend verify that what it stored is what was selected.
 */
export async function prepareFiles(
  files: readonly File[],
  signal: AbortSignal,
): Promise<MessageAttachmentFile[]> {
  if (files.length > MAX_MESSAGE_ATTACHMENTS) {
    throw new MessageAttachmentError('invalid');
  }
  const prepared: MessageAttachmentFile[] = [];
  for (const file of files) {
    if (!isAttachmentType(file.type))
      throw new MessageAttachmentError('invalid');
    if (file.size <= 0) throw new MessageAttachmentError('invalid');
    if (file.size > MAX_MESSAGE_ATTACHMENT_BYTES) {
      throw new MessageAttachmentError('too_large');
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (signal.aborted) throw new MessageAttachmentError('cancelled');
    prepared.push({
      filename: file.name,
      contentType: file.type,
      bytes,
      sha256: await sha256Hex(bytes),
    });
  }
  return prepared;
}
