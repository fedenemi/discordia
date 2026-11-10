import { getActiveSession } from '../auth/activeSession';
import {
  parsePresenceFrame,
  type PresenceAdapter,
  type PresenceCommand,
  type PresenceConnection,
  type PresenceListener,
} from './protocol';

type SocketFactory = (url: string, token: string) => WebSocket;
/** The socket owns its native listeners; the login coordinator owns retries.
 * Abort detaches every callback before closing, so late frames cannot revive an
 * old observation. Platform factories carry credentials outside the URL.
 */
class PresenceSocket implements PresenceConnection {
  private socket: WebSocket;
  private closed = false;
  constructor(
    base: string,
    open: SocketFactory,
    private listener: PresenceListener,
    private signal: AbortSignal,
  ) {
    const session = getActiveSession();
    if (!session || signal.aborted)
      throw new Error('Presence requires a session');
    const url = new URL('/ws', base);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    this.socket = open(url.toString(), session.accessToken);
    this.socket.addEventListener('message', this.message);
    this.socket.addEventListener('error', this.fail);
    this.socket.addEventListener('close', this.fail);
    signal.addEventListener('abort', this.close, { once: true });
  }
  close = () => {
    if (this.closed) return;
    this.closed = true;
    this.signal.removeEventListener('abort', this.close);
    this.socket.removeEventListener('message', this.message);
    this.socket.removeEventListener('close', this.fail);
    this.socket.removeEventListener('error', this.fail);
    this.socket.close();
  };
  private fail = () => {
    if (this.closed) return;
    this.close();
    this.listener.closed();
  };
  private message = (event: MessageEvent) => {
    if (this.closed || this.signal.aborted) return;
    try {
      if (typeof event.data !== 'string' || event.data.length > 32_768)
        throw new Error('Invalid frame');
      const frame = parsePresenceFrame(JSON.parse(event.data));
      if (frame) this.listener.frame(frame);
    } catch {
      this.fail();
    }
  };
  send(command: PresenceCommand) {
    if (this.closed || this.signal.aborted)
      throw new Error('Presence socket closed');
    this.socket.send(JSON.stringify(command));
  }
}

/** Dedicated presence admission never depends on DM readiness or navigation. */
export function createGatewayPresenceAdapter(
  base: string,
  open: SocketFactory,
): PresenceAdapter {
  return {
    connect: (listener, signal) =>
      new PresenceSocket(base, open, listener, signal),
  };
}
