import { sessionStore } from '../auth/session';
import { apiBaseUrl } from '../config/api';

/**
 * One session socket per signed-in staff browser tab. Owner services announce
 * changes through it and each screen reads its own data again when told to, so
 * a change made in another staff session appears without a refresh button.
 *
 * Wire contract: `discordia-infra/docs/contracts/realtime-gateway-v1.md`. This
 * is a deliberately smaller client than the one in `discordia-app` (the two
 * repositories share no code): the Backoffice only receives content-free cues
 * addressed to staff or to everyone, so it keeps no per-server sequences and
 * treats every break the same way. There is no resume. After any reconnection
 * the gateway reports ready and every subscriber re-reads once; that
 * event-driven read is the repair for anything missed while disconnected.
 */
export type LiveStatus = 'idle' | 'connecting' | 'ready' | 'reconnecting';
export type LiveSocket = Pick<
  WebSocket,
  'send' | 'close' | 'onmessage' | 'onerror' | 'onclose'
>;
export type LiveSocketFactory = (url: string, token: string) => LiveSocket;
type SessionSource = {
  subscribe(listener: () => void): () => void;
  getSnapshot(): { session: { accessToken: string } | null };
};

const MAX_FRAME_LENGTH = 64 * 1024;
const CONNECT_TIMEOUT_MS = 10_000;
const HEARTBEAT_ACK_TIMEOUT_MS = 10_000;
const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 30_000];

/** The Gateway serves the socket at `/ws` on the same origin as the API prefix. */
export function liveSocketUrl(base: string): string {
  const url = new URL('/ws', base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

/** The bearer travels as a subprotocol because browsers cannot set socket headers. */
const openBrowserSocket: LiveSocketFactory = (url, token) =>
  new WebSocket(url, ['discordia.auth.v1', `discordia.jwt.${token}`]);

export function createLiveGateway(
  base: string = apiBaseUrl,
  sessions: SessionSource = sessionStore,
  openSocket: LiveSocketFactory = openBrowserSocket,
) {
  const statusListeners = new Set<() => void>();
  const resyncHandlers = new Set<() => void>();
  const eventHandlers = new Map<string, Set<() => void>>();
  let status: LiveStatus = 'idle';
  let socket: LiveSocket | undefined;
  let token: string | undefined;
  let identified = false;
  let attempts = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ackTimer: ReturnType<typeof setTimeout> | undefined;

  function setStatus(next: LiveStatus) {
    if (status === next) return;
    status = next;
    statusListeners.forEach(listener => listener());
  }

  function closeSocket() {
    clearTimeout(timer);
    clearTimeout(ackTimer);
    timer = ackTimer = undefined;
    if (!socket) return;
    socket.onmessage = socket.onerror = socket.onclose = null;
    socket.close();
    socket = undefined;
  }

  /** Waits grow to 30 s with jitter so staff tabs do not reconnect in step. */
  function drop() {
    closeSocket();
    if (!token) return;
    setStatus('reconnecting');
    const delay =
      RECONNECT_DELAYS_MS[Math.min(attempts, RECONNECT_DELAYS_MS.length - 1)] ?? 30_000;
    attempts += 1;
    timer = setTimeout(connect, delay * (0.8 + Math.random() * 0.4));
  }

  function connect() {
    closeSocket();
    if (!token) return;
    identified = false;
    if (status === 'idle') setStatus('connecting');
    const opened = openSocket(liveSocketUrl(base), token);
    socket = opened;
    timer = setTimeout(drop, CONNECT_TIMEOUT_MS);
    opened.onerror = drop;
    opened.onclose = drop;
    opened.onmessage = (event: MessageEvent) => {
      if (socket !== opened) return;
      try {
        receive(parseFrame(event.data));
      } catch {
        // A frame this client cannot trust may hide a change: start over.
        drop();
      }
    };
  }

  function heartbeat(intervalMs: number) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      socket?.send(JSON.stringify({ type: 'gateway.heartbeat.v1' }));
      clearTimeout(ackTimer);
      ackTimer = setTimeout(drop, HEARTBEAT_ACK_TIMEOUT_MS);
      heartbeat(intervalMs);
    }, intervalMs);
  }

  function ready(frame: Record<string, unknown>) {
    const seconds = frame.heartbeat_seconds;
    if (!identified || typeof seconds !== 'number' || seconds < 1 || seconds > 300)
      throw new Error('invalid ready frame');
    attempts = 0;
    heartbeat(seconds * 1000);
    setStatus('ready');
    // Anything loaded before this point may predate a change missed while offline.
    resyncHandlers.forEach(handler => handler());
  }

  function receive(frame: Record<string, unknown>) {
    if (frame.type === 'connected' && !identified) {
      identified = true;
      socket?.send(JSON.stringify({ type: 'gateway.identify.v1' }));
    } else if (frame.type === 'gateway.ready.v1') ready(frame);
    else if (frame.type === 'gateway.dispatch.v1') {
      if (status !== 'ready' || typeof frame.event !== 'string')
        throw new Error('invalid dispatch frame');
      eventHandlers.get(frame.event)?.forEach(handler => handler());
    } else if (frame.type === 'gateway.heartbeat_ack.v1') clearTimeout(ackTimer);
    else if (frame.type === 'gateway.resync.v1')
      resyncHandlers.forEach(handler => handler());
    else if (frame.type === 'error') throw new Error('gateway error');
    // Unknown types are ignored so the server can add frames safely.
  }

  /** A new login or a renewed token needs a new handshake; logout stops everything. */
  function followSession() {
    const next = sessions.getSnapshot().session?.accessToken;
    if (next === token) return;
    token = next;
    attempts = 0;
    closeSocket();
    if (token) connect();
    else setStatus('idle');
  }

  return {
    /** Follow the staff session until the returned function is called. */
    start() {
      const unsubscribe = sessions.subscribe(followSession);
      followSession();
      return () => {
        unsubscribe();
        token = undefined;
        closeSocket();
        setStatus('idle');
      };
    },
    status: () => status,
    onStatus(listener: () => void) {
      statusListeners.add(listener);
      return () => void statusListeners.delete(listener);
    },
    /** Events are cues without data here, so handlers take no argument. */
    onEvent(event: string, handler: () => void) {
      const handlers = eventHandlers.get(event) ?? new Set();
      eventHandlers.set(event, handlers);
      handlers.add(handler);
      return () => void handlers.delete(handler);
    },
    onResync(handler: () => void) {
      resyncHandlers.add(handler);
      return () => void resyncHandlers.delete(handler);
    },
  };
}

export type LiveGateway = ReturnType<typeof createLiveGateway>;

function parseFrame(data: unknown): Record<string, unknown> {
  if (typeof data !== 'string' || data.length > MAX_FRAME_LENGTH)
    throw new Error('invalid frame');
  const value: unknown = JSON.parse(data);
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid frame');
  return value as Record<string, unknown>;
}

/** The single gateway of this tab; `SessionGate` starts and stops it. */
export const liveGateway = createLiveGateway();
