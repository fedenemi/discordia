import { getActiveSession } from '../auth/activeSession';
import type { DirectSocketFactory } from '../directMessages/socket';
import {
  parseCallEvent,
  PrivateCallError,
  type CallCommand,
  type CallEvent,
} from './protocol';

type Pending = {
  command: CallCommand;
  resolve(event: CallEvent): void;
  reject(error: PrivateCallError): void;
  timer: ReturnType<typeof setTimeout>;
};
export type CallSocketListener = {
  ready(endpoint: string): void;
  event(event: CallEvent): void;
  closed(): void;
};

/** A separate session-wide socket keeps calls independent of DM navigation and
 * room participation. Every request has a deadline and correlation ID. Closing
 * rejects uncertainty; neither this transport nor reconnect repeats mutations.
 */
export class PrivateCallSocket {
  private socket: WebSocket;
  private pending = new Map<string, Pending>();
  private timer: ReturnType<typeof setTimeout>;
  private ready = false;
  private closed = false;
  private identity = getActiveSession()?.identity;
  constructor(
    base: string,
    open: DirectSocketFactory,
    private listener: CallSocketListener,
  ) {
    const session = getActiveSession();
    if (!session) throw new PrivateCallError('connection');
    const url = new URL('/ws', base);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    this.socket = open(url.toString(), session.accessToken);
    this.timer = setTimeout(this.fail, 10_000);
    this.socket.addEventListener('message', this.message);
    this.socket.addEventListener('error', this.fail);
    this.socket.addEventListener('close', this.fail);
  }
  private current() {
    const identity = getActiveSession()?.identity;
    return (
      !this.closed &&
      identity?.userId === this.identity?.userId &&
      identity?.sessionId === this.identity?.sessionId
    );
  }
  private fail = () => {
    if (this.closed) return;
    this.close();
    this.listener.closed();
  };
  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.socket.removeEventListener('message', this.message);
    this.socket.removeEventListener('error', this.fail);
    this.socket.removeEventListener('close', this.fail);
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new PrivateCallError('uncertain'));
    }
    this.pending.clear();
    this.socket.close();
  }
  command(command: CallCommand): Promise<CallEvent> {
    if (!this.current() || !this.ready || this.pending.size >= 128)
      return Promise.reject(new PrivateCallError('connection'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(this.fail, 10_000);
      this.pending.set(command.request_id, { command, resolve, reject, timer });
      try {
        this.socket.send(JSON.stringify(command));
      } catch {
        this.fail();
      }
    });
  }
  private message = (message: MessageEvent) => {
    if (!this.current()) return;
    try {
      if (typeof message.data !== 'string' || message.data.length > 32_768)
        throw new PrivateCallError('invalid_response');
      const event = parseCallEvent(
        JSON.parse(message.data),
        this.identity!.userId,
      );
      if (!event) return;
      if (event.type === 'call.ready.v1') {
        if (this.ready) throw new PrivateCallError('invalid_response');
        this.ready = true;
        clearTimeout(this.timer);
        this.listener.ready(event.endpoint_id);
      } else {
        if (!this.ready) throw new PrivateCallError('invalid_response');
        this.settle(event);
        this.listener.event(event);
      }
    } catch {
      this.fail();
    }
  };
  private settle(event: CallEvent) {
    if (!('request_id' in event) || !event.request_id) return;
    const pending = this.pending.get(event.request_id);
    if (!pending) return; // A late duplicate cannot settle another command.
    const command = pending.command;
    if (
      event.type !== 'call.error.v1' &&
      (command.type === 'call.signal.v1'
        ? event.type !== 'call.signal_ack.v1' ||
          event.call_id !== command.call_id
        : event.type !== 'call.ack.v1' ||
          (event.call === null
            ? command.type !== 'call.sync.v1'
            : 'call_id' in command && command.call_id !== undefined
              ? event.call.id !== command.call_id
              : command.type === 'call.start.v1' &&
                event.call.conversation_id !== command.conversation_id))
    )
      throw new PrivateCallError('invalid_response');
    clearTimeout(pending.timer);
    this.pending.delete(event.request_id);
    if (event.type === 'call.error.v1')
      pending.reject(new PrivateCallError(event.code));
    else pending.resolve(event);
  }
}
