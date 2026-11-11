import {
  parseMessageAttachments,
  type MessageAttachment,
} from '../messages/attachments';
import { validateChannelMessage } from '../messages/channelMessages';

export const isDirectId = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new DirectError('unavailable');
  return value as Record<string, unknown>;
}
export class DirectError extends Error {
  constructor(readonly code: string) {
    super('No pudimos completar la operación de mensajes directos.');
  }
}
/** Decimal strings remain exact on Hermes and browsers, including signed Int64's upper bound. */
export function sequence(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9][0-9]*)$/.test(value) ||
    value.length > 19 ||
    BigInt(value) > 9223372036854775807n
  )
    throw new DirectError('unavailable');
  return value;
}
function timestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}
export type DirectRow = {
  id: string;
  conversation_id: string;
  author_id: string;
  recipient_id: string;
  client_message_id: string;
  sequence: string;
  content: string | null;
  attachments?: readonly MessageAttachment[];
  created_at: string;
  revision: number;
  edited_at: string | null;
  deleted_at: string | null;
};
export type DirectSummary = {
  id: string;
  participants: [string, string];
  created_at: string;
  updated_at: string;
  last_sequence: string;
};
export type DirectCommand =
  | {
      type: 'dm.send.v1';
      attachment_ids?: readonly string[];
      recipient_id: string;
      client_message_id: string;
      content: string;
    }
  | {
      type: 'dm.edit.v1';
      conversation_id: string;
      message_id: string;
      content: string;
    }
  | { type: 'dm.delete.v1'; conversation_id: string; message_id: string };
export function parseDirectRow(value: unknown, user: string): DirectRow {
  const row = object(value);
  const attachments = parseMessageAttachments(row.attachments);
  if (
    ![
      'id',
      'conversation_id',
      'author_id',
      'recipient_id',
      'client_message_id',
    ].every((key) => isDirectId(row[key])) ||
    row.author_id === row.recipient_id ||
    (row.author_id !== user && row.recipient_id !== user) ||
    !timestamp(row.created_at) ||
    !Number.isSafeInteger(row.revision) ||
    (row.revision as number) < 0 ||
    !(row.edited_at === null || timestamp(row.edited_at)) ||
    !(row.deleted_at === null || timestamp(row.deleted_at)) ||
    !attachments ||
    (row.deleted_at !== null && attachments.length !== 0) ||
    (row.content === null) !== (row.deleted_at !== null) ||
    (row.content !== null &&
      (typeof row.content !== 'string' ||
        validateChannelMessage(row.content, attachments.length))) ||
    ((row.edited_at !== null || row.deleted_at !== null) &&
      row.revision === 0) ||
    sequence(row.sequence) === '0'
  )
    throw new DirectError('unavailable');
  return { ...row, attachments } as DirectRow;
}
export function parseDirectSummary(
  value: unknown,
  user: string,
): DirectSummary {
  const row = object(value);
  if (
    !isDirectId(row.id) ||
    !Array.isArray(row.participants) ||
    row.participants.length !== 2 ||
    !row.participants.every(isDirectId) ||
    row.participants[0] === row.participants[1] ||
    !row.participants.includes(user) ||
    !timestamp(row.created_at) ||
    !timestamp(row.updated_at)
  )
    throw new DirectError('unavailable');
  sequence(row.last_sequence);
  return row as DirectSummary;
}
/** Retain tombstones and maximum revisions; an old ACK cannot restore deleted text. */
export function mergeDirectRows(
  current: readonly DirectRow[],
  incoming: DirectRow,
): DirectRow[] {
  const previous = current.find((row) => row.id === incoming.id);
  if (previous) {
    if (
      previous.conversation_id !== incoming.conversation_id ||
      previous.sequence !== incoming.sequence ||
      previous.author_id !== incoming.author_id ||
      previous.recipient_id !== incoming.recipient_id ||
      previous.client_message_id !== incoming.client_message_id ||
      Date.parse(previous.created_at) !== Date.parse(incoming.created_at)
    )
      throw new DirectError('unavailable');
    if (previous.deleted_at || previous.revision >= incoming.revision)
      return [...current];
  } else if (
    current.some(
      (row) =>
        row.sequence === incoming.sequence ||
        (row.author_id === incoming.author_id &&
          row.client_message_id === incoming.client_message_id),
    )
  )
    throw new DirectError('unavailable');
  return [...current.filter((row) => row.id !== incoming.id), incoming].sort(
    (a, b) => (BigInt(a.sequence) < BigInt(b.sequence) ? -1 : 1),
  );
}
export type DirectHistoryPage = {
  items: DirectRow[];
  has_more: boolean;
  next_cursor: string | null;
  through: string;
};
export type DirectListPage = {
  items: DirectSummary[];
  next_cursor: string | null;
};
export type DirectListener = {
  ready(): void;
  row(row: DirectRow): void;
  recovery(id: string): void;
  error(error: DirectError): void;
  closed(): void;
};
export type DirectConnectionHandle = {
  command(command: DirectCommand): Promise<DirectRow>;
  close(): void;
};
export type DirectAdapter = {
  list(signal: AbortSignal, cursor?: string): Promise<DirectListPage>;
  withRecipient(id: string, signal: AbortSignal): Promise<DirectSummary | null>;
  history(
    id: string,
    signal: AbortSignal,
    after?: string,
    through?: string,
  ): Promise<DirectHistoryPage>;
  connect(
    listener: DirectListener,
    signal: AbortSignal,
  ): DirectConnectionHandle;
};
