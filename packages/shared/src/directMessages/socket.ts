import { validAttachmentIds } from '../messages/attachments';
import { getActiveSession } from '../auth/activeSession';
import { validateChannelMessage } from '../messages/channelMessages';
import {
  DirectError,
  isDirectId,
  object,
  parseDirectRow,
  type DirectCommand,
  type DirectConnectionHandle,
  type DirectListener,
  type DirectRow,
} from './protocol';

export type DirectSocketFactory = (url: string, token: string) => WebSocket;
type Pending = {
  command: DirectCommand;
  resolve(row: DirectRow): void;
  reject(error: DirectError): void;
  timer: ReturnType<typeof setTimeout>;
};

/** One outstanding command per socket: ordinary DM errors have no correlation ID.
 * A timeout retires this connection, so a late ACK/error cannot settle another
 * command. The session owner must reconcile before using a replacement socket.
 */
class DirectSocket implements DirectConnectionHandle {
  private socket: WebSocket;
  private pending?: Pending;
  private ready = false;
  private connected = false;
  private closed = false;
  private timer: ReturnType<typeof setTimeout>;
  private session = getActiveSession();
  constructor(
    base: string,
    open: DirectSocketFactory,
    private listener: DirectListener,
    private signal: AbortSignal,
  ) {
    if (!this.session || signal.aborted) throw new DirectError('connection');
    const url = new URL('/ws', base);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    this.socket = open(url.toString(), this.session.accessToken);
    this.timer = setTimeout(() => this.fail(), 10_000);
    this.socket.addEventListener('message', this.onMessage);
    this.socket.addEventListener('error', this.onFailure);
    this.socket.addEventListener('close', this.onFailure);
    signal.addEventListener('abort', this.onAbort, { once: true });
  }
  private sameSession() {
    const active = getActiveSession();
    return (
      active?.identity.sessionId === this.session?.identity.sessionId &&
      active?.identity.userId === this.session?.identity.userId
    );
  }
  private onAbort = () => this.close();
  private onFailure = () => this.fail();
  private fail() {
    if (this.closed) return;
    this.close();
    this.listener.closed();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.signal.removeEventListener('abort', this.onAbort);
    this.socket.removeEventListener('message', this.onMessage);
    this.socket.removeEventListener('error', this.onFailure);
    this.socket.removeEventListener('close', this.onFailure);
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(new DirectError('uncertain'));
      this.pending = undefined;
    }
    this.socket.close();
  }
  /** Sends validate their explicit file IDs. Edits carry no file list, so their
   * empty text must reach Communications, which checks the stored attachments.
   * The session owner also checks the currently represented message before edit.
   */
  command(command: DirectCommand): Promise<DirectRow> {
    if (this.closed || !this.ready || !this.sameSession())
      return Promise.reject(new DirectError('connection'));
    if (this.pending) return Promise.reject(new DirectError('busy'));
    if (
      ('content' in command &&
        validateChannelMessage(
          command.content,
          command.type === 'dm.send.v1' ? command.attachment_ids?.length : 1,
        )) ||
      (command.type === 'dm.send.v1'
        ? !validAttachmentIds(command.attachment_ids ?? []) ||
          !isDirectId(command.recipient_id) ||
          !isDirectId(command.client_message_id) ||
          command.recipient_id === this.session?.identity.userId
        : !isDirectId(command.conversation_id) ||
          !isDirectId(command.message_id))
    )
      return Promise.reject(new DirectError('invalid_request'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(), 10_000);
      this.pending = { command, resolve, reject, timer };
      try {
        this.socket.send(JSON.stringify(command));
      } catch {
        this.fail();
      }
    });
  }
  private onMessage = (event: MessageEvent) => {
    if (this.closed || this.signal.aborted || !this.sameSession()) return;
    try {
      if (typeof event.data !== 'string' || event.data.length > 32_768)
        throw new DirectError('unavailable');
      this.receive(object(JSON.parse(event.data)));
    } catch {
      this.fail();
    }
  };
  private receive(frame: Record<string, unknown>) {
    if (frame.type === 'connected') {
      this.connected = true;
      return;
    }
    if (frame.type === 'dm.ready.v1' && this.connected && !this.ready) {
      this.ready = true;
      clearTimeout(this.timer);
      this.listener.ready();
      return;
    }
    if (typeof frame.type !== 'string' || !frame.type.startsWith('dm.')) return;
    if (frame.type === 'dm.error.v1') {
      this.onError(frame);
      return;
    }
    if (!this.ready) throw new DirectError('unavailable');
    if (frame.type === 'dm.recovery_required.v1') {
      if (!isDirectId(frame.conversation_id))
        throw new DirectError('unavailable');
      this.listener.recovery(frame.conversation_id);
      return;
    }
    const events = [
      'dm.message_created.v1',
      'dm.message_updated.v1',
      'dm.message_deleted.v1',
    ];
    const acks = [
      'dm.message_ack.v1',
      'dm.message_edit_ack.v1',
      'dm.message_delete_ack.v1',
    ];
    if (!events.includes(frame.type) && !acks.includes(frame.type))
      throw new DirectError('unavailable');
    const row = parseDirectRow(frame.message, this.session!.identity.userId);
    if (acks.includes(frame.type)) this.ack(frame.type, row);
    this.listener.row(row);
  }
  private ack(type: string, row: DirectRow) {
    const pending = this.pending;
    if (!pending) return;
    const command = pending.command;
    const matches =
      row.author_id === this.session!.identity.userId &&
      (command.type === 'dm.send.v1'
        ? type === 'dm.message_ack.v1' &&
          row.client_message_id === command.client_message_id &&
          row.recipient_id === command.recipient_id
        : row.conversation_id === command.conversation_id &&
          row.id === command.message_id &&
          type ===
            (command.type === 'dm.edit.v1'
              ? 'dm.message_edit_ack.v1'
              : 'dm.message_delete_ack.v1'));
    if (!matches) throw new DirectError('unavailable');
    clearTimeout(pending.timer);
    this.pending = undefined;
    pending.resolve(row);
  }
  private onError(frame: Record<string, unknown>) {
    if (
      ![
        'invalid_request',
        'not_found',
        'conflict',
        'unavailable',
        'delivery_unavailable',
      ].includes(String(frame.code))
    )
      throw new DirectError('unavailable');
    if (frame.code === 'delivery_unavailable') {
      if (!isDirectId(frame.message_id)) throw new DirectError('unavailable');
      this.listener.error(new DirectError('delivery_unavailable'));
      return;
    }
    const pending = this.pending;
    // Unavailable may hide an ambiguous durable commit; retire before a retry.
    if (frame.code === 'unavailable') {
      this.fail();
      return;
    }
    if (!pending) {
      this.fail();
      return;
    }
    clearTimeout(pending.timer);
    this.pending = undefined;
    pending.reject(new DirectError(String(frame.code)));
  }
}
export function connectDirectSocket(
  base: string,
  open: DirectSocketFactory,
  listener: DirectListener,
  signal: AbortSignal,
): DirectConnectionHandle {
  return new DirectSocket(base, open, listener, signal);
}
