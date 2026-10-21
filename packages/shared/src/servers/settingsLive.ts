import { getActiveSession } from '../auth/activeSession';
import {
  socketUrl,
  validUuid,
  type SocketFactory,
} from '../notifications/gatewayUnreadLiveProtocol';
import { isSettingsVersion } from './settings';

export type SettingsLiveListener = Readonly<{
  ready(id: string, revision: string): void;
  invalidated(id: string, revision: string): void;
  unavailable(id: string): void;
  failed(id?: string): void;
}>;
export type SettingsLiveAdapter = Readonly<{
  connect(
    ids: readonly string[],
    listener: SettingsLiveListener,
    signal: AbortSignal,
  ): void;
}>;

/** Each bounded socket owns membership-only settings scopes, independent of navigation/unread. */
export function createGatewaySettingsLiveAdapter(
  apiBaseUrl: string,
  openSocket: SocketFactory = (url, token) =>
    new WebSocket(url, ['discordia.auth.v1', `discordia.jwt.${token}`]),
): SettingsLiveAdapter {
  return {
    connect(ids, listener, signal) {
      if (signal.aborted) return;
      const session = getActiveSession();
      if (
        !session ||
        !ids.length ||
        ids.length > 500 ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => !validUuid(id))
      ) {
        listener.failed();
        return;
      }
      const socket = openSocket(socketUrl(apiBaseUrl), session.accessToken);
      new SettingsConnection(socket, ids, listener, signal).start();
    },
  };
}

class SettingsConnection {
  private closed = false;
  private subscribed = false;
  private ready = new Set<string>();
  private pending: Set<string>;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(
    private socket: WebSocket,
    private ids: readonly string[],
    private listener: SettingsLiveListener,
    private signal: AbortSignal,
  ) {
    this.pending = new Set(ids);
  }
  start() {
    this.signal.addEventListener('abort', this.close, { once: true });
    this.timer = setTimeout(() => this.fail(), 10_000);
    this.socket.onmessage = this.receive;
    this.socket.onerror = () => this.fail();
    this.socket.onclose = () => this.fail();
    if (this.signal.aborted) this.close();
  }
  private close = () => {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.signal.removeEventListener('abort', this.close);
    this.socket.onmessage = this.socket.onerror = this.socket.onclose = null;
    this.socket.close();
  };
  private fail() {
    if (this.closed) return;
    this.close();
    this.listener.failed();
  }
  private receive = (event: MessageEvent) => {
    if (this.closed) return;
    try {
      if (typeof event.data !== 'string' || event.data.length > 8192)
        throw new Error();
      const value: unknown = JSON.parse(event.data);
      if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error();
      this.control(value as Record<string, unknown>);
    } catch {
      this.fail();
    }
  };
  private control(value: Record<string, unknown>) {
    if (value.type === 'connected' && !this.subscribed) {
      this.subscribed = true;
      for (let offset = 0; offset < this.ids.length; offset += 100)
        this.socket.send(
          JSON.stringify({
            type: 'server.settings.subscribe.v1',
            server_ids: this.ids.slice(offset, offset + 100),
          }),
        );
      return;
    }
    if (value.type === 'error') {
      this.fail();
      return;
    }
    if (
      typeof value.type !== 'string' ||
      !value.type.startsWith('server.settings.')
    )
      return;
    const id = value.server_id;
    const revisioned =
      value.type === 'server.settings.ready.v1' ||
      value.type === 'server.settings.invalidated.v1';
    if (
      !this.subscribed ||
      typeof id !== 'string' ||
      !this.ids.includes(id) ||
      Object.keys(value).length !== (revisioned ? 3 : 2)
    )
      throw new Error();
    if (revisioned) this.revision(value.type, id, value.settings_version);
    else if (value.type === 'server.settings.unavailable.v1') {
      this.pending.delete(id);
      this.ready.delete(id);
      this.listener.unavailable(id);
    } else if (value.type !== 'server.settings.unsubscribed.v1')
      throw new Error();
    if (!this.pending.size) clearTimeout(this.timer);
  }
  private revision(type: string, id: string, revision: unknown) {
    if (!isSettingsVersion(revision)) throw new Error();
    if (type === 'server.settings.ready.v1') {
      this.pending.delete(id);
      this.ready.add(id);
      this.listener.ready(id, revision);
    } else {
      if (!this.ready.has(id)) throw new Error();
      this.listener.invalidated(id, revision);
    }
  }
}
