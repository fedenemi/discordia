import { getActiveSession } from '../auth/activeSession';
import {
  socketUrl,
  validCounter,
  validUuid,
  type SocketFactory,
} from '../notifications/gatewayUnreadLiveProtocol';

/** Revision hints contain no metadata or grants; navigation HTTP remains authority. */
export type NavigationUnavailableReason =
  'forbidden' | 'server_deleted' | 'server_suspended';
export type NavigationLiveListener = Readonly<{
  ready(revision: string): void;
  invalidated(revision: string): void;
  failed(denied: boolean, reason?: NavigationUnavailableReason): void;
}>;
export type NavigationLiveAdapter = Readonly<{
  connect(
    serverId: string,
    listener: NavigationLiveListener,
    signal: AbortSignal,
  ): void;
}>;

/** Reuse the existing authenticated Gateway route, with one scope per owned socket. */
export function createGatewayNavigationLiveAdapter(
  apiBaseUrl: string,
  openSocket: SocketFactory = (url, token) =>
    new WebSocket(url, ['discordia.auth.v1', `discordia.jwt.${token}`]),
): NavigationLiveAdapter {
  return {
    connect(serverId, listener, signal) {
      const session = getActiveSession();
      if (!session || !validUuid(serverId)) {
        listener.failed(true);
        return;
      }
      if (signal.aborted) return;
      const socket = openSocket(socketUrl(apiBaseUrl), session.accessToken);
      new NavigationConnection(socket, serverId, listener, signal).start();
    },
  };
}

class NavigationConnection {
  private closed = false;
  private subscribed = false;
  private ready = false;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(
    private socket: WebSocket,
    private serverId: string,
    private listener: NavigationLiveListener,
    private signal: AbortSignal,
  ) {}

  start() {
    this.signal.addEventListener('abort', this.close, { once: true });
    this.timer = setTimeout(() => this.fail(false), 10_000);
    this.socket.onmessage = this.receive;
    this.socket.onerror = () => this.fail(false);
    this.socket.onclose = (event) => this.fail(event.code === 1008);
    if (this.signal.aborted) this.close();
  }

  private close = () => {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.signal.removeEventListener('abort', this.close);
    this.socket.onmessage = null;
    this.socket.onerror = null;
    this.socket.onclose = null;
    this.socket.close();
  };

  private fail(denied: boolean, reason?: NavigationUnavailableReason) {
    if (this.closed) return;
    this.close();
    if (reason) this.listener.failed(denied, reason);
    else this.listener.failed(denied);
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
      this.fail(false);
    }
  };

  private control(value: Record<string, unknown>) {
    if (value.type === 'connected' && !this.subscribed) {
      this.subscribed = true;
      this.socket.send(
        JSON.stringify({
          type: 'server.navigation.subscribe.v1',
          server_id: this.serverId,
        }),
      );
    } else if (value.type === 'error') {
      if (
        typeof value.message !== 'string' ||
        (value.server_id !== undefined && value.server_id !== this.serverId)
      )
        throw new Error();
      const reason =
        value.code === 'forbidden' ||
        value.code === 'server_deleted' ||
        value.code === 'server_suspended'
          ? value.code
          : undefined;
      this.fail(reason !== undefined, reason);
    } else if (
      value.type === 'server.navigation.ready.v1' ||
      value.type === 'server.navigation.invalidated.v1'
    ) {
      if (
        !this.subscribed ||
        value.server_id !== this.serverId ||
        !validCounter(value.access_version) ||
        value.access_version === '0'
      )
        throw new Error();
      if (value.type === 'server.navigation.ready.v1') {
        this.ready = true;
        clearTimeout(this.timer);
        this.listener.ready(value.access_version);
      } else {
        if (!this.ready) throw new Error();
        this.listener.invalidated(value.access_version);
      }
    }
  }
}
