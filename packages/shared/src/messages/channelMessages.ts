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
  nextCursor?: string;
}>;

export type ChannelHistoryRequest = Readonly<{
  cursor?: string;
  limit?: number;
}>;

export type ChannelMessagesListener = Readonly<{
  onStatus(status: ChannelConnectionStatus): void;
  onMessage(message: ChannelMessage): void;
  onError(error: unknown): void;
}>;

export type ChannelMessagesConnection = Readonly<{
  loadHistory(request?: ChannelHistoryRequest): Promise<ChannelHistoryPage>;
  send(command: SendChannelMessage): Promise<ChannelMessage>;
  close(): void;
}>;

export type ChannelMessagesAdapter = Readonly<{
  connect(
    context: Readonly<{
      serverId: string;
      channelId: string;
      afterSequence?: number;
    }>,
    listener: ChannelMessagesListener,
  ): Promise<ChannelMessagesConnection>;
}>;

export class ChannelMessagesError extends Error {
  constructor(
    message: string,
    readonly code:
      'connection' | 'forbidden' | 'validation' | 'unavailable' = 'unavailable',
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
  return error instanceof ChannelMessagesError
    ? error.message
    : 'No pudimos completar la operación. Intentá nuevamente.';
}

/** Merge acknowledgements and broadcasts without rendering a persisted message twice. */
export function mergeChannelMessage(
  current: readonly ChannelMessage[],
  incoming: ChannelMessage,
): readonly ChannelMessage[] {
  const duplicate = current.some(
    (message) =>
      message.id === incoming.id ||
      (message.channelId === incoming.channelId &&
        message.sequence === incoming.sequence),
  );
  if (duplicate) return current;
  return [...current, incoming].sort(
    (left, right) =>
      left.sequence - right.sequence ||
      left.createdAt.localeCompare(right.createdAt),
  );
}

export function mergeChannelMessages(
  current: readonly ChannelMessage[],
  incoming: readonly ChannelMessage[],
): readonly ChannelMessage[] {
  return incoming.reduce(mergeChannelMessage, current);
}
