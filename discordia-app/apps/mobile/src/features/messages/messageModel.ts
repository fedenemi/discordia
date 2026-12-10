import {
  MAX_MESSAGE_ATTACHMENT_BYTES,
  MESSAGE_ATTACHMENT_TYPES,
  type ChannelConnectionStatus,
  type ChannelMessage,
  type MessageAttachmentType,
} from '@discordia/shared';

/** Consecutive messages closer than this share one author header. */
export const GROUP_WINDOW_MS = 7 * 60_000;

export type ConversationRow =
  | Readonly<{ kind: 'day'; key: string; label: string }>
  | Readonly<{
      kind: 'message';
      key: string;
      message: ChannelMessage;
      /** First of a run: shows avatar, author and time. */
      head: boolean;
    }>;

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

const longDay = new Intl.DateTimeFormat('es-AR', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});
const clock = new Intl.DateTimeFormat('es-AR', { hour: '2-digit', minute: '2-digit' });

/** "Hoy", "Ayer" or the full date, relative to the device's local calendar. */
export function dayLabel(date: Date, now: Date = new Date()): string {
  if (dayKey(date) === dayKey(now)) return 'Hoy';
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  return dayKey(date) === dayKey(yesterday) ? 'Ayer' : longDay.format(date);
}

export function timeLabel(iso: string): string {
  return clock.format(new Date(iso));
}

/**
 * Rows for the conversation list, oldest first: a separator before the first
 * message of each local day, and a compact (headerless) row for a message that
 * follows another from the same author within a few minutes. A deleted message
 * breaks the run so the tombstone is not mistaken for part of the next text.
 */
export function buildConversationRows(
  messages: readonly ChannelMessage[],
  now: Date = new Date(),
): ConversationRow[] {
  const rows: ConversationRow[] = [];
  let previous: ChannelMessage | undefined;
  for (const message of messages) {
    const created = new Date(message.createdAt);
    const newDay = !previous || dayKey(new Date(previous.createdAt)) !== dayKey(created);
    if (newDay) {
      rows.push({
        kind: 'day',
        key: `day-${dayKey(created)}`,
        label: dayLabel(created, now),
      });
    }
    const continues =
      !newDay &&
      previous !== undefined &&
      previous.authorId === message.authorId &&
      !previous.deletedAt &&
      !message.deletedAt &&
      created.getTime() - new Date(previous.createdAt).getTime() < GROUP_WINDOW_MS;
    rows.push({ kind: 'message', key: message.id, message, head: !continues });
    previous = message;
  }
  return rows;
}

type PickedFile = Readonly<{ name: string; mimeType?: string; size?: number }>;

/**
 * Why a picked file cannot be attached, as an attachment error code, or
 * `undefined` when it may be uploaded. Mirrors the published limits so a
 * refusal happens before the file is read.
 */
export function attachmentPickError(
  file: PickedFile,
): 'invalid' | 'too_large' | undefined {
  const allowed = (MESSAGE_ATTACHMENT_TYPES as readonly string[]).includes(
    file.mimeType ?? '',
  );
  if (!allowed || !file.name.trim() || !file.size || file.size <= 0) return 'invalid';
  return file.size > MAX_MESSAGE_ATTACHMENT_BYTES ? 'too_large' : undefined;
}

export function isImageAttachment(type: MessageAttachmentType): boolean {
  return type !== 'application/pdf';
}

export function toHex(bytes: Uint8Array): string {
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

/** "1,5 MB" style size for a file chip. */
export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toLocaleString('es-AR', { maximumFractionDigits: 1 })} ${units[unit]}`;
}

/**
 * What the message field shows. While the member may not write here, the
 * reason replaces the prompt and the kept draft is hidden so it cannot cover
 * it; the draft comes back with the permission.
 */
export function composerField(
  sendNotice: string | undefined,
  placeholder: string,
  draft: string,
): Readonly<{ editable: boolean; placeholder: string; value: string }> {
  return sendNotice
    ? { editable: false, placeholder: sendNotice, value: '' }
    : { editable: true, placeholder, value: draft };
}

type ComposerChat = Readonly<{
  draftError: string;
  error: string;
  status: ChannelConnectionStatus;
}>;

/**
 * The one problem line above the message field. A send the channel rejects
 * while it stays connected is reported nowhere else on the screen, so it
 * belongs here. A lost or refused connection is already the status strip's
 * text and is left to it. The draft's own error is dropped while writing is
 * blocked, because the notice in the field already says why nothing is sent.
 */
export function composerProblem(
  chat: ComposerChat,
  attachmentError: string,
  blocked: boolean,
): string {
  const terminal = chat.status === 'error' || chat.status === 'closed';
  return (
    (blocked ? '' : chat.draftError) || attachmentError || (terminal ? '' : chat.error)
  );
}
