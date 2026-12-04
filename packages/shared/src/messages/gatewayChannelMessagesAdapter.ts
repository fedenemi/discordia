import { validAttachmentIds } from './attachments';
import { parseChannelMessage } from './channelMessageWire';
import { parseReactionUpdate, reactionRequestId } from './channelReactionWire';
import {
  reactionKey,
  type ChannelReactionUpdate,
  type SetChannelReaction,
} from './channelReactions';
import {
  ChannelMessagesError,
  type ChannelMessage,
  type ChannelMessagesWithHistoryAdapter,
  type ChannelMessagesConnection,
  type ChannelMessagesListener,
  type SendChannelMessage,
  type EditChannelMessage,
  type DeleteChannelMessage,
} from './channelMessages';

import { createGatewayChannelHistory } from './gatewayChannelHistory';
import { getActiveSession } from '../auth/activeSession';

const CONNECTION_TIMEOUT_MS = 10_000;
const ACKNOWLEDGEMENT_TIMEOUT_MS = 10_000;

type ConnectionContext = Readonly<{
  serverId: string;
  channelId: string;
  signal?: AbortSignal;
  afterSequence?: number;
}>;

type PendingSend = Readonly<{
  key: string;
  operation: 'send' | 'edit' | 'delete';
  resolve(message: ChannelMessage): void;
  reject(error: ChannelMessagesError): void;
  timer: ReturnType<typeof setTimeout>;
}>;
type PendingReaction = Readonly<{
  command: SetChannelReaction;
  resolve(update: ChannelReactionUpdate): void;
  reject(error: ChannelMessagesError): void;
  timer: ReturnType<typeof setTimeout>;
}>;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseEnvelope(data: unknown): Record<string, unknown> | undefined {
  if (typeof data !== 'string') return undefined;
  try {
    const parsed: unknown = JSON.parse(data);
    return isObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function safeServerError(
  code: unknown,
  operation: 'view' | 'send' | 'edit' | 'delete' = 'send',
): ChannelMessagesError {
  if (code === 'forbidden') {
    return new ChannelMessagesError(
      operation === 'view'
        ? 'No tenés permiso para acceder a este canal.'
        : 'No tenés permiso para enviar mensajes en este canal.',
      'forbidden',
    );
  }
  if (code === 'invalid_format' || code === 'validation_error') {
    if (operation === 'view') {
      return new ChannelMessagesError(
        'No pudimos acceder a este canal. Intentá nuevamente.',
        'unavailable',
      );
    }
    return new ChannelMessagesError(
      'No pudimos validar el mensaje. Revisá el contenido e intentá nuevamente.',
      'validation',
    );
  }
  if (
    code === 'not_found' &&
    (operation === 'edit' || operation === 'delete')
  ) {
    return new ChannelMessagesError('', 'not_found');
  }
  if (code === 'not_found' || code === 'channel_deleted') {
    return new ChannelMessagesError(
      'Este canal ya no está disponible.',
      'unavailable',
    );
  }
  if (code === 'delivery_unavailable') {
    return new ChannelMessagesError(
      'Se interrumpió la entrega en vivo. El resultado de un mensaje pendiente puede ser incierto.',
      'delivery_failed',
    );
  }
  return new ChannelMessagesError(
    'No pudimos completar la operación. Intentá nuevamente.',
    'unavailable',
  );
}

function connectionError(): ChannelMessagesError {
  return new ChannelMessagesError(
    'No pudimos conectar con el canal. Revisá tu conexión e intentá nuevamente.',
    'connection',
  );
}

function sendCommand(command: SendChannelMessage): string {
  return JSON.stringify({
    type: 'send_message',
    server_id: command.serverId,
    channel_id: command.channelId,
    client_message_id: command.clientMessageId,
    content: command.content,
    ...(command.attachmentIds?.length
      ? { attachment_ids: command.attachmentIds }
      : {}),
  });
}

/**
 * Owns one channel subscription and each send until its persisted acknowledgement.
 * Both platforms share this protocol; only credential transport differs. Socket
 * readiness is insufficient: history starts after channel admission and replay.
 * Cancellation closes pending sockets, and timeouts leave retries to the shared
 * hook, which preserves the client message ID when persistence is uncertain.
 */
class GatewayChannelMessagesConnection implements ChannelMessagesConnection {
  private readonly readyPromise: Promise<ChannelMessagesConnection>;
  private readonly abortHandler = () => this.abortConnection();
  private readonly connectionTimer: ReturnType<typeof setTimeout>;
  private resolveReady!: (connection: ChannelMessagesConnection) => void;
  private rejectReady!: (error: ChannelMessagesError) => void;
  private ready = false;
  private subscribeSent = false;
  private settled = false;
  private closed = false;
  private pendingSend: PendingSend | undefined;
  private pendingReaction: PendingReaction | undefined;
  private lastReactionAck: string | undefined;

  constructor(
    private readonly socket: WebSocket,
    private readonly context: ConnectionContext,
    private readonly identity: Readonly<{ userId: string }>,
    private readonly listener: ChannelMessagesListener,
  ) {
    this.readyPromise = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.connectionTimer = setTimeout(
      () => this.failConnection(connectionError()),
      CONNECTION_TIMEOUT_MS,
    );
    this.listener.onStatus('connecting');
    this.socket.onmessage = (event) => this.handleMessage(event.data);
    this.socket.onerror = () => this.failConnection(connectionError());
    this.socket.onclose = () => {
      if (!this.closed) this.failConnection(connectionError());
    };
    this.context.signal?.addEventListener('abort', this.abortHandler, {
      once: true,
    });
    if (this.context.signal?.aborted) this.abortConnection();
  }

  waitUntilReady(): Promise<ChannelMessagesConnection> {
    return this.readyPromise;
  }

  send(command: SendChannelMessage): Promise<ChannelMessage> {
    if (!validAttachmentIds(command.attachmentIds ?? []))
      return Promise.reject(new ChannelMessagesError('', 'validation'));
    return this.execute('send', command.clientMessageId, sendCommand(command));
  }

  edit(command: EditChannelMessage): Promise<ChannelMessage> {
    return this.execute(
      'edit',
      command.messageId,
      JSON.stringify({
        type: 'edit_message',
        channel_id: command.channelId,
        message_id: command.messageId,
        content: command.content,
      }),
    );
  }

  delete(command: DeleteChannelMessage): Promise<ChannelMessage> {
    return this.execute(
      'delete',
      command.messageId,
      JSON.stringify({
        type: 'delete_message',
        channel_id: command.channelId,
        message_id: command.messageId,
      }),
    );
  }

  /** Reuse command exclusion; request IDs correlate reactions without trusting client identity. */
  setReaction(command: SetChannelReaction): Promise<ChannelReactionUpdate> {
    if (!this.ready || this.closed || this.socket.readyState !== WebSocket.OPEN)
      return Promise.reject(connectionError());
    if (this.pendingSend || this.pendingReaction)
      return Promise.reject(new ChannelMessagesError('', 'unavailable'));
    if (
      command.channelId !== this.context.channelId ||
      !reactionRequestId(command.requestId) ||
      (command.emoji.kind === 'custom' && !reactionRequestId(command.emoji.id))
    )
      return Promise.reject(new ChannelMessagesError('', 'validation'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => this.failConnection(new ChannelMessagesError('', 'uncertain')),
        ACKNOWLEDGEMENT_TIMEOUT_MS,
      );
      this.pendingReaction = { command, resolve, reject, timer };
      try {
        this.socket.send(
          JSON.stringify({
            type: command.reacted ? 'add_reaction' : 'remove_reaction',
            request_id: command.requestId,
            channel_id: command.channelId,
            message_id: command.messageId,
            emoji:
              command.emoji.kind === 'unicode'
                ? { kind: 'unicode', value: command.emoji.value }
                : { kind: 'custom', id: command.emoji.id },
          }),
        );
      } catch {
        this.failConnection(connectionError());
      }
    });
  }

  /** One in-flight command lets uncorrelated protocol errors resolve safely. */
  private execute(
    operation: 'send' | 'edit' | 'delete',
    key: string,
    payload: string,
  ): Promise<ChannelMessage> {
    if (
      !this.ready ||
      this.closed ||
      this.socket.readyState !== WebSocket.OPEN
    ) {
      return Promise.reject(connectionError());
    }
    if (this.pendingSend || this.pendingReaction) {
      return Promise.reject(
        new ChannelMessagesError(
          'Esperá a que termine la operación actual.',
          'unavailable',
        ),
      );
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => this.handleAcknowledgementTimeout(key),
        ACKNOWLEDGEMENT_TIMEOUT_MS,
      );
      this.pendingSend = { key, operation, resolve, reject, timer };
      try {
        this.socket.send(payload);
      } catch {
        this.failConnection(connectionError());
      }
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearConnectionTimer();
    this.detachAbortListener();
    this.rejectPending(connectionError());
    try {
      this.socket.close();
    } catch {
      // Closing is best-effort during screen teardown.
    }
    this.listener.onStatus('closed');
  }

  private handleMessage(data: unknown): void {
    if (this.closed) return;
    const envelope = parseEnvelope(data);
    if (!envelope) {
      this.listener.onError(safeServerError('invalid_payload'));
      return;
    }
    this.handleEnvelope(envelope);
  }

  private handleEnvelope(envelope: Record<string, unknown>): void {
    if (
      envelope.type === 'message_reaction_ack' ||
      envelope.type === 'message_reaction_updated'
    ) {
      this.handleReaction(envelope);
      return;
    }
    if (envelope.type === 'message_delete_ack') {
      this.handleDeleteAcknowledgement(envelope);
      return;
    }
    if (envelope.type === 'message_edit_ack') {
      this.handleEditAcknowledgement(envelope);
      return;
    }
    if (envelope.type === 'message_ack') {
      this.handleAcknowledgement(envelope);
      return;
    }
    if (envelope.type === 'connected') this.handleConnected();
    else if (envelope.type === 'subscribed') this.handleSubscribed(envelope);
    else if (
      envelope.type === 'message_created' ||
      envelope.type === 'message_updated' ||
      envelope.type === 'message_deleted'
    )
      this.handleCreated(envelope);
    else if (envelope.type === 'error') this.handleServerError(envelope);
  }

  /** Only a matching ACK settles the command; broadcasts carry actor state, not request identity. */
  private handleReaction(envelope: Record<string, unknown>): void {
    const acknowledgement = envelope.type === 'message_reaction_ack';
    const pending = this.pendingReaction;
    if (acknowledgement && envelope.request_id !== pending?.command.requestId)
      return;
    if (!this.ready || envelope.channel_id !== this.context.channelId) return;
    const update = parseReactionUpdate(envelope, {
      ...this.context,
      userId: this.identity.userId,
    });
    if (
      !update ||
      (acknowledgement &&
        (!pending ||
          !update.own ||
          update.messageId !== pending.command.messageId ||
          reactionKey(update.emoji) !== reactionKey(pending.command.emoji) ||
          update.reactedByUser !== pending.command.reacted))
    ) {
      this.failConnection(new ChannelMessagesError('', 'uncertain'));
      return;
    }
    this.listener.onReaction?.(update);
    if (!acknowledgement || !pending) return;
    clearTimeout(pending.timer);
    this.pendingReaction = undefined;
    this.lastReactionAck = pending.command.requestId;
    pending.resolve(update);
  }

  private handleConnected(): void {
    if (this.subscribeSent || this.closed) return;
    try {
      this.socket.send(
        JSON.stringify({
          type: 'subscribe',
          channel_id: this.context.channelId,
          ...(this.context.afterSequence !== undefined
            ? { after: this.context.afterSequence }
            : {}),
        }),
      );
    } catch {
      this.failConnection(connectionError());
      return;
    }
    this.subscribeSent = true;
  }

  private handleSubscribed(envelope: Record<string, unknown>): void {
    if (this.ready || this.closed || !this.subscribeSent) return;
    if (envelope.channel_id !== this.context.channelId) {
      this.failConnection(safeServerError('invalid_payload'));
      return;
    }
    this.ready = true;
    this.settled = true;
    this.clearConnectionTimer();
    this.listener.onStatus('connected');
    this.resolveReady(this);
  }

  private handleCreated(envelope: Record<string, unknown>): void {
    if (envelope.channel_id !== this.context.channelId) return;
    const message = this.parseWireMessage(envelope.message);
    const valid =
      message &&
      (envelope.type === 'message_created' ||
        (envelope.type === 'message_updated' &&
          message.editedAt &&
          !message.deletedAt) ||
        (envelope.type === 'message_deleted' && message.deletedAt));
    if (valid) {
      this.listener.onMessage(message);
      if (message.deletedAt) this.resolveDelete(message);
    } else this.listener.onError(safeServerError('invalid_payload'));
  }

  private handleAcknowledgement(envelope: Record<string, unknown>): void {
    const message = this.parseWireMessage(envelope.message);
    if (!message || envelope.client_message_id !== message.clientMessageId) {
      this.listener.onError(safeServerError('invalid_payload'));
      this.rejectPending(safeServerError('invalid_payload'));
      return;
    }
    this.listener.onMessage(message);
    if (
      this.pendingSend?.operation !== 'send' ||
      this.pendingSend.key !== message.clientMessageId
    )
      return;
    clearTimeout(this.pendingSend.timer);
    const pending = this.pendingSend;
    this.pendingSend = undefined;
    pending.resolve(message);
  }

  private handleEditAcknowledgement(envelope: Record<string, unknown>): void {
    const message = this.parseWireMessage(envelope.message);
    if (!message || !message.own || !message.editedAt || message.deletedAt) {
      this.failConnection(new ChannelMessagesError('', 'uncertain'));
      return;
    }
    this.listener.onMessage(message);
    const pending = this.pendingSend;
    if (pending?.operation !== 'edit' || pending.key !== message.id) return;
    clearTimeout(pending.timer);
    this.pendingSend = undefined;
    pending.resolve(message);
  }

  /** Moderators receive foreign tombstones too; persisted identity binds the result to this channel. */
  private handleDeleteAcknowledgement(envelope: Record<string, unknown>): void {
    const message = this.parseWireMessage(envelope.message);
    if (!message?.deletedAt || message.content !== null) {
      this.failConnection(new ChannelMessagesError('', 'uncertain'));
      return;
    }
    this.listener.onMessage(message);
    this.resolveDelete(message);
  }

  /** A matching authoritative deletion event can settle a lost command ACK safely. */
  private resolveDelete(message: ChannelMessage): void {
    const pending = this.pendingSend;
    if (pending?.operation !== 'delete' || pending.key !== message.id) return;
    clearTimeout(pending.timer);
    this.pendingSend = undefined;
    pending.resolve(message);
  }

  /** Filter refusals settle only their matching command and never retire channel admission. */
  private handleFilterError(envelope: Record<string, unknown>): void {
    const pending = this.pendingSend;
    if (
      !this.ready ||
      !pending ||
      envelope.channel_id !== this.context.channelId
    )
      return;
    const matches =
      pending.operation === 'send'
        ? envelope.client_message_id === pending.key &&
          envelope.message_id === undefined
        : pending.operation === 'edit' &&
          envelope.message_id === pending.key &&
          envelope.client_message_id === undefined;
    if (!matches || envelope.request_id !== undefined) return;
    this.rejectPending(
      new ChannelMessagesError(
        '',
        envelope.code as
          | 'forbidden_word'
          | 'message_filter_unavailable'
          | 'mentions_unavailable',
      ),
    );
  }

  private handleServerError(envelope: Record<string, unknown>): void {
    const { code, request_id: requestId } = envelope;
    if (
      code === 'forbidden_word' ||
      code === 'message_filter_unavailable' ||
      code === 'mentions_unavailable'
    ) {
      this.handleFilterError(envelope);
      return;
    }
    if (requestId !== undefined) {
      this.handleReactionError(code, requestId);
      return;
    }
    const pendingSend = this.pendingSend;
    const error = safeServerError(code, pendingSend?.operation ?? 'view');

    if (!this.ready) {
      this.failConnection(error);
      return;
    }

    if (error.code === 'validation') {
      if (pendingSend) this.rejectPending(error);
      else this.listener.onError(error);
      return;
    }

    if (pendingSend && error.code === 'forbidden') {
      // A command denial does not revoke read access to an admitted channel.
      this.rejectPending(error);
      return;
    }

    if (error.code === 'delivery_failed') {
      // This envelope has no message ID, so a concurrent pending send remains uncertain.
      // Terminal feedback closes the stream; closing rejects that send as a connection loss.
      this.listener.onError(error);
      this.close();
      return;
    }

    if (
      (pendingSend?.operation === 'edit' ||
        pendingSend?.operation === 'delete') &&
      (error.code === 'not_found' ||
        code === 'edit_unavailable' ||
        code === 'delete_unavailable')
    ) {
      this.rejectPending(error);
      return;
    }
    this.rejectPending(error);
    this.listener.onError(error);
  }

  /** A reaction denial is operation-local; it never revokes the admitted conversation. */
  private handleReactionError(code: unknown, requestId: unknown): void {
    if (!reactionRequestId(requestId)) return;
    if (
      code === 'delivery_unavailable' &&
      (requestId === this.lastReactionAck ||
        requestId === this.pendingReaction?.command.requestId)
    ) {
      this.failConnection(new ChannelMessagesError('', 'delivery_failed'));
      return;
    }
    if (requestId !== this.pendingReaction?.command.requestId) return;
    const error = new ChannelMessagesError(
      'No pudimos cambiar la reacción.',
      code === 'not_found' ? 'not_found' : safeServerError(code).code,
    );
    this.rejectReaction(error);
  }

  private parseWireMessage(value: unknown): ChannelMessage | undefined {
    return parseChannelMessage(value, {
      serverId: this.context.serverId,
      channelId: this.context.channelId,
      userId: this.identity.userId,
    });
  }

  private failConnection(error: ChannelMessagesError): void {
    if (this.closed) return;
    this.closed = true;
    this.clearConnectionTimer();
    this.detachAbortListener();
    this.rejectPending(error);
    if (!this.settled) {
      this.settled = true;
      this.listener.onStatus('error');
      this.rejectReady(error);
    } else {
      this.listener.onStatus('error');
      this.listener.onError(error);
    }
    try {
      this.socket.close();
    } catch {
      // The connection is already unusable; socket close errors add no recovery.
    }
  }

  private abortConnection(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearConnectionTimer();
    this.detachAbortListener();
    this.rejectPending(connectionError());
    if (!this.settled) {
      this.settled = true;
      this.rejectReady(connectionError());
    }
    try {
      this.socket.close();
    } catch {
      // The screen no longer owns this socket, even if close fails.
    }
  }

  private rejectPending(error: ChannelMessagesError): void {
    this.rejectReaction(error);
    if (!this.pendingSend) return;
    clearTimeout(this.pendingSend.timer);
    const pending = this.pendingSend;
    this.pendingSend = undefined;
    pending.reject(error);
  }

  private rejectReaction(error: ChannelMessagesError): void {
    const pending = this.pendingReaction;
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingReaction = undefined;
    pending.reject(error);
  }

  private handleAcknowledgementTimeout(key: string): void {
    if (this.pendingSend?.key !== key) return;
    const pending = this.pendingSend;
    if (pending.operation === 'edit' || pending.operation === 'delete') {
      this.failConnection(new ChannelMessagesError('', 'uncertain'));
      return;
    }
    this.pendingSend = undefined;
    pending.reject(
      new ChannelMessagesError(
        'No recibimos confirmación del mensaje. Podés volver a intentarlo.',
        'unavailable',
      ),
    );
  }

  private clearConnectionTimer(): void {
    clearTimeout(this.connectionTimer);
  }

  private detachAbortListener(): void {
    this.context.signal?.removeEventListener('abort', this.abortHandler);
  }
}

/**
 * Compose authorized HTTP history with the shared Communications socket lifecycle.
 * The platform opens a socket using the current in-memory access token: browser
 * subprotocols or native headers. Neither credentials nor sockets are persisted;
 * each connect attempt owns its socket until abort, failure, or explicit close.
 * Gateway authenticates admission; Communications authorizes the channel.
 */
export function createGatewayChannelMessagesAdapter(
  apiBaseUrl: string,
  openSocket: (url: string, accessToken: string) => WebSocket,
  fetchImplementation: typeof fetch = fetch,
): ChannelMessagesWithHistoryAdapter {
  const url = new URL('/ws', apiBaseUrl);
  if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol === 'http:') url.protocol = 'ws:';
  else throw new Error('Unsupported Gateway URL protocol');
  return {
    loadHistory: createGatewayChannelHistory(
      apiBaseUrl,
      getActiveSession,
      fetchImplementation,
    ),
    connect(context, listener) {
      const session = getActiveSession();
      if (!session?.accessToken || context.signal?.aborted) {
        return Promise.reject(connectionError());
      }
      try {
        const socket = openSocket(url.toString(), session.accessToken);
        const connection = new GatewayChannelMessagesConnection(
          socket,
          context,
          { userId: session.identity.userId },
          listener,
        );
        return connection.waitUntilReady();
      } catch {
        return Promise.reject(connectionError());
      }
    },
  };
}
