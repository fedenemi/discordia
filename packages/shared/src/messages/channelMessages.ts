export const CHANNEL_MESSAGE_MAX_LENGTH = 2_000;

export type ChannelMessage = Readonly<{
  id: string;
  serverId: string;
  channelId: string;
  authorId: string;
  clientMessageId: string;
  sequence: number;
  content: string;
  createdAt: string;
  own: boolean;
}>;

export type SendChannelMessage = Readonly<{
  serverId: string;
  channelId: string;
  clientMessageId: string;
  content: string;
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
}>;

export type ChannelMessagesListener = Readonly<{
  /** Connected means the channel is subscribed, not merely that the socket opened. */
  onStatus(status: ChannelConnectionStatus): void;
  onMessage(message: ChannelMessage): void;
  onError(error: unknown): void;
}>;

export type ChannelMessagesConnection = Readonly<{
  /** Resolves with the persisted acknowledgement or rejects on command or connection failure. */
  send(command: SendChannelMessage): Promise<ChannelMessage>;
  close(): void;
}>;

export type ChannelMessagesAdapter = Readonly<{
  /** Web history capability; Mobile's message adapter does not implement DIS-139 here. */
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
      | 'unavailable'
      | 'delivery_failed' = 'unavailable',
  ) {
    super(message);
  }
}

/** Mirrors the Communications text-message validation contract. */
export function validateChannelMessage(value: string): string | undefined {
  if (!value.trim()) return 'Escribí un mensaje antes de enviarlo.';
  if (value.includes('\0')) return 'El mensaje contiene un carácter no válido.';
  if ([...value].length > CHANNEL_MESSAGE_MAX_LENGTH) {
    return `El mensaje puede tener hasta ${CHANNEL_MESSAGE_MAX_LENGTH} caracteres.`;
  }
  return undefined;
}

export function channelMessagesErrorMessage(error: unknown): string {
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
    case 'delivery_failed':
      return 'Se interrumpió la entrega en vivo. El resultado de un mensaje pendiente puede ser incierto.';
    case 'unavailable':
      return 'No pudimos completar la operación. Intentá nuevamente.';
    default:
      return 'No pudimos completar la operación. Intentá nuevamente.';
  }
}

/** Merge acknowledgements and broadcasts without rendering a persisted message twice. */
export function mergeChannelMessage(
  current: readonly ChannelMessage[],
  incoming: ChannelMessage,
): readonly ChannelMessage[] {
  const duplicate = current.some(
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
  if (duplicate) return current;
  return [...current, incoming].sort(
    (left, right) =>
      left.sequence - right.sequence ||
      left.createdAt.localeCompare(right.createdAt),
  );
}
