import { MessageAttachmentError, type MessageAttachment } from './attachments';
import type { MentionTarget } from './mentions';
import type {
  ChannelReaction,
  ChannelReactionUpdate,
  SetChannelReaction,
} from './channelReactions';

export const CHANNEL_MESSAGE_MAX_LENGTH = 2_000;

export type ChannelMessage = Readonly<{
  id: string;
  serverId: string;
  channelId: string;
  authorId: string;
  clientMessageId: string;
  sequence: number;
  content: string | null;
  createdAt: string;
  /** Legacy fixtures may omit mutation fields; wire readers normalize revision to zero. */
  revision?: number;
  editedAt?: string | null;
  deletedAt?: string | null;
  own: boolean;
  attachments?: readonly MessageAttachment[];
  /** Legacy local fixtures may omit this; wire readers normalize it to []. */
  mentions?: readonly MentionTarget[];
  /** Absent on creation events; only personalized history establishes a baseline. */
  reactions?: readonly ChannelReaction[];
  reactionsRevision?: number;
}>;

export type EditChannelMessage = Readonly<{
  channelId: string;
  messageId: string;
  content: string;
}>;

export type DeleteChannelMessage = Readonly<{
  channelId: string;
  messageId: string;
}>;

export type SendChannelMessage = Readonly<{
  serverId: string;
  channelId: string;
  clientMessageId: string;
  content: string;
  attachmentIds?: readonly string[];
}>;

export type ChannelConnectionStatus =
  'connecting' | 'connected' | 'error' | 'closed';

export type ChannelHistoryPage = Readonly<{
  messages: readonly ChannelMessage[];
  nextCursor?: number;
}>;

export type ChannelHistoryRequest = Readonly<{
  serverId: string;
  channelId: string;
  before?: number;
  limit?: number;
  signal?: AbortSignal;
}>;

export type ChannelMessagesListener = Readonly<{
  /** Connected means the channel is subscribed, not merely that the socket opened. */
  onStatus(status: ChannelConnectionStatus): void;
  onMessage(message: ChannelMessage): void;
  onReaction?(update: ChannelReactionUpdate): void;
  onError(error: unknown): void;
}>;

export type ChannelMessagesConnection = Readonly<{
  /** Resolves with the persisted acknowledgement or rejects on command or connection failure. */
  send(command: SendChannelMessage): Promise<ChannelMessage>;
  /** Existing read/send fixtures can omit editing; real and mutation fixtures implement it. */
  edit?(command: EditChannelMessage): Promise<ChannelMessage>;
  /** Read/send fixtures may omit deletion; real connections return a persisted tombstone. */
  delete?(command: DeleteChannelMessage): Promise<ChannelMessage>;
  /** Desired own membership; the authenticated transport supplies actor identity. */
  setReaction?(command: SetChannelReaction): Promise<ChannelReactionUpdate>;
  close(): void;
}>;

export type ChannelMessagesAdapter = Readonly<{
  /** Durable history capability through the authorized Gateway route. */
  loadHistory?(request: ChannelHistoryRequest): Promise<ChannelHistoryPage>;
  /** Resolve only after channel subscription is established; this protects the first history read. */
  connect(
    context: Readonly<{
      serverId: string;
      channelId: string;
      signal?: AbortSignal;
      afterSequence?: number;
    }>,
    listener: ChannelMessagesListener,
  ): Promise<ChannelMessagesConnection>;
}>;

export type ChannelMessagesWithHistoryAdapter = ChannelMessagesAdapter &
  Required<Pick<ChannelMessagesAdapter, 'loadHistory'>>;

export class ChannelMessagesError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'connection'
      | 'forbidden'
      | 'validation'
      | 'forbidden_word'
      | 'message_filter_unavailable'
      | 'mentions_unavailable'
      | 'unavailable'
      | 'delivery_failed'
      | 'not_found'
      | 'uncertain' = 'unavailable',
  ) {
    super(message);
  }
}

/** Validate text with an already validated attachment count. File references and
 * their ownership are checked separately; the server authorizes association.
 */
export function validateChannelMessage(
  value: string,
  attachmentCount = 0,
): string | undefined {
  if (!value.trim() && !attachmentCount)
    return 'Escribí un mensaje antes de enviarlo.';
  if (value.includes('\0')) return 'El mensaje contiene un carácter no válido.';
  if ([...value].length > CHANNEL_MESSAGE_MAX_LENGTH) {
    return `El mensaje puede tener hasta ${CHANNEL_MESSAGE_MAX_LENGTH} caracteres.`;
  }
  return undefined;
}

export function channelMessagesErrorMessage(error: unknown): string {
  if (error instanceof MessageAttachmentError) return error.message;
  if (!(error instanceof ChannelMessagesError)) {
    return 'No pudimos completar la operación. Intentá nuevamente.';
  }

  switch (error.code) {
    case 'connection':
      return 'La conexión se cerró. Volvé a intentarlo.';
    case 'forbidden':
      return 'No tenés permiso para usar este canal.';
    case 'validation':
      return 'El mensaje no es válido.';
    case 'forbidden_word':
      return 'El mensaje contiene una palabra prohibida por este servidor.';
    case 'mentions_unavailable':
      return 'No pudimos verificar las menciones. El mensaje no se guardó; podés reintentar.';
    case 'message_filter_unavailable':
      return 'No pudimos verificar el filtro del servidor. El cambio no se guardó; intentá nuevamente.';
    case 'delivery_failed':
      return 'Se interrumpió la entrega en vivo. El resultado de un mensaje pendiente puede ser incierto.';
    case 'not_found':
      return 'Este mensaje ya no está disponible para editar.';
    case 'uncertain':
      return 'No recibimos confirmación de la edición. Reconectá y actualizá el historial antes de reintentar.';
    case 'unavailable':
      return 'No pudimos completar la operación. Intentá nuevamente.';
    default:
      return 'No pudimos completar la operación. Intentá nuevamente.';
  }
}

/**
 * Merge creation, history and mutation state by persisted identity. Revisions
 * advance the existing row without advancing its creation cursor. Keeping
 * tombstones in this list prevents delayed active states from restoring text.
 * Creation ACKs may include microseconds that MongoDB truncates on persistence;
 * compare creation times at millisecond precision and retain the original value.
 */
export function mergeChannelMessage(
  current: readonly ChannelMessage[],
  incoming: ChannelMessage,
): readonly ChannelMessage[] {
  const index = current.findIndex(
    (message) =>
      message.id === incoming.id ||
      (message.serverId === incoming.serverId &&
        message.channelId === incoming.channelId &&
        message.sequence === incoming.sequence) ||
      (message.serverId === incoming.serverId &&
        message.channelId === incoming.channelId &&
        message.authorId === incoming.authorId &&
        message.clientMessageId === incoming.clientMessageId),
  );
  if (index >= 0) {
    const previous = current[index];
    if (
      previous.id !== incoming.id ||
      previous.serverId !== incoming.serverId ||
      previous.channelId !== incoming.channelId ||
      previous.sequence !== incoming.sequence ||
      previous.authorId !== incoming.authorId ||
      previous.clientMessageId !== incoming.clientMessageId ||
      Date.parse(previous.createdAt) !== Date.parse(incoming.createdAt) ||
      (incoming.revision ?? 0) <= (previous.revision ?? 0) ||
      previous.deletedAt
    )
      return current;
    return current.map((message, position) =>
      position === index
        ? { ...incoming, createdAt: previous.createdAt }
        : message,
    );
  }
  return [...current, incoming].sort(
    (left, right) =>
      left.sequence - right.sequence ||
      left.createdAt.localeCompare(right.createdAt),
  );
}
