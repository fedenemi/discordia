import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import {
  socketUrl,
  validCounter,
  validUuid,
  type SocketFactory,
} from '../notifications/gatewayUnreadLiveProtocol';

/**
 * One session socket per signed-in client carries every live update. The owning
 * backend service builds each payload, so features patch the state they already
 * hold instead of re-reading over HTTP. The wire contract is
 * `discordia-infra/docs/contracts/realtime-gateway-v1.md`.
 *
 * There is no resume. Whenever a change may have been missed (a reconnect, a
 * server-requested resync, a sequence that went backwards) features are told to
 * re-read what they show, once. That event-driven read is the only repair; no
 * timer, focus change or button ever triggers one.
 */
export type LiveStatus = 'idle' | 'connecting' | 'ready' | 'reconnecting';
export type LiveDispatch = Readonly<{
  event: string;
  data: Readonly<Record<string, unknown>>;
  serverId?: string;
}>;
/** An absent `serverId` means every scope must be re-read. */
export type LiveResync = Readonly<{ serverId?: string }>;
export type LiveGateway = Readonly<{
  /** Follow the active session until the returned function is called. */
  start(): () => void;
  status(): LiveStatus;
  onStatus(listener: () => void): () => void;
  onEvent(event: string, handler: (dispatch: LiveDispatch) => void): () => void;
  onResync(handler: (resync: LiveResync) => void): () => void;
}>;

const MAX_FRAME_LENGTH = 64 * 1024;
const CONNECT_TIMEOUT_MS = 10_000;
const HEARTBEAT_ACK_TIMEOUT_MS = 10_000;
const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 30_000];
const RECENT_SEQUENCES = 64;

type Sequences = { highest: bigint; recent: string[] };

export function createLiveGateway(
  apiBaseUrl: string,
  openSocket: SocketFactory = (url, token) =>
    new WebSocket(url, ['discordia.auth.v1', `discordia.jwt.${token}`]),
): LiveGateway {
  const statusListeners = new Set<() => void>();
  const resyncHandlers = new Set<(resync: LiveResync) => void>();
  const eventHandlers = new Map<
    string,
    Set<(dispatch: LiveDispatch) => void>
  >();
  const sequences = new Map<string, Sequences>();
  let status: LiveStatus = 'idle';
  let socket: WebSocket | undefined;
  let token: string | undefined;
  let identified = false;
  let attempts = 0;
  let heartbeatMs = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ackTimer: ReturnType<typeof setTimeout> | undefined;

  function setStatus(next: LiveStatus) {
    if (status === next) return;
    status = next;
    statusListeners.forEach((listener) => listener());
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

  /** Reconnect waits grow to 30 s with jitter so clients do not return in step. */
  function drop() {
    closeSocket();
    if (!token) return;
    setStatus('reconnecting');
    const base =
      RECONNECT_DELAYS_MS[Math.min(attempts, RECONNECT_DELAYS_MS.length - 1)]!;
    attempts += 1;
    timer = setTimeout(connect, base * (0.8 + Math.random() * 0.4));
  }

  function connect() {
    closeSocket();
    if (!token) return;
    identified = false;
    if (status === 'idle') setStatus('connecting');
    const opened = openSocket(socketUrl(apiBaseUrl), token);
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

  function heartbeat() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      socket?.send(JSON.stringify({ type: 'gateway.heartbeat.v1' }));
      clearTimeout(ackTimer);
      ackTimer = setTimeout(drop, HEARTBEAT_ACK_TIMEOUT_MS);
      heartbeat();
    }, heartbeatMs);
  }

  function resync(scope: LiveResync) {
    resyncHandlers.forEach((handler) => handler(scope));
  }

  function ready(frame: Record<string, unknown>) {
    const seconds = frame.heartbeat_seconds;
    if (
      !identified ||
      !Array.isArray(frame.servers) ||
      typeof seconds !== 'number' ||
      seconds < 1 ||
      seconds > 300
    )
      throw new Error();
    sequences.clear();
    for (const scope of frame.servers as unknown[]) {
      const server = scope as Record<string, unknown> | null;
      if (
        !server ||
        !validUuid(server.server_id) ||
        !validCounter(server.live_seq)
      )
        throw new Error();
      sequences.set(server.server_id, {
        highest: BigInt(server.live_seq),
        recent: [],
      });
    }
    attempts = 0;
    heartbeatMs = seconds * 1000;
    heartbeat();
    setStatus('ready');
    // Anything loaded before this baseline may predate a missed change.
    resync({});
  }

  /** A sequence is not contiguous per client, so only going backwards matters. */
  function accept(
    serverId: string,
    seq: string,
  ): 'new' | 'duplicate' | 'regressed' {
    const known = sequences.get(serverId) ?? { highest: 0n, recent: [] };
    sequences.set(serverId, known);
    if (known.recent.includes(seq)) return 'duplicate';
    const value = BigInt(seq);
    known.recent.push(seq);
    if (known.recent.length > RECENT_SEQUENCES) known.recent.shift();
    if (value <= known.highest) return 'regressed';
    known.highest = value;
    return 'new';
  }

  function dispatch(frame: Record<string, unknown>) {
    const { event, data, server_id: serverId, seq } = frame;
    if (
      status !== 'ready' ||
      typeof event !== 'string' ||
      !data ||
      typeof data !== 'object' ||
      Array.isArray(data) ||
      (serverId !== undefined && !validUuid(serverId)) ||
      (seq !== undefined && (!validCounter(seq) || serverId === undefined))
    )
      throw new Error();
    if (typeof serverId === 'string' && typeof seq === 'string') {
      const outcome = accept(serverId, seq);
      if (outcome === 'duplicate') return;
      if (outcome === 'regressed') return resync({ serverId });
    }
    const value: LiveDispatch = {
      event,
      data: data as Record<string, unknown>,
      ...(typeof serverId === 'string' ? { serverId } : {}),
    };
    eventHandlers.get(event)?.forEach((handler) => handler(value));
  }

  function receive(frame: Record<string, unknown>) {
    if (frame.type === 'connected' && !identified) {
      identified = true;
      socket?.send(JSON.stringify({ type: 'gateway.identify.v1' }));
    } else if (frame.type === 'gateway.ready.v1') ready(frame);
    else if (frame.type === 'gateway.dispatch.v1') dispatch(frame);
    else if (frame.type === 'gateway.heartbeat_ack.v1') clearTimeout(ackTimer);
    else if (frame.type === 'gateway.resync.v1') {
      if (frame.all === true) resync({});
      else if (validUuid(frame.server_id))
        resync({ serverId: frame.server_id });
      else throw new Error();
    } else if (frame.type === 'error') throw new Error();
    // Unknown types are ignored so the server can add frames safely.
  }

  /** A new login or renewed token needs a new handshake; logout stops everything. */
  function followSession() {
    const next = getActiveSession()?.accessToken;
    if (next === token) return;
    token = next;
    attempts = 0;
    closeSocket();
    if (token) connect();
    else {
      sequences.clear();
      setStatus('idle');
    }
  }

  return {
    start() {
      const unsubscribe = subscribeToSession(followSession);
      followSession();
      return () => {
        unsubscribe();
        token = undefined;
        closeSocket();
        setStatus('idle');
      };
    },
    status: () => status,
    onStatus(listener) {
      statusListeners.add(listener);
      return () => void statusListeners.delete(listener);
    },
    onEvent(event, handler) {
      const handlers = eventHandlers.get(event) ?? new Set();
      eventHandlers.set(event, handlers);
      handlers.add(handler);
      return () => void handlers.delete(handler);
    },
    onResync(handler) {
      resyncHandlers.add(handler);
      return () => void resyncHandlers.delete(handler);
    },
  };
}

function parseFrame(data: unknown): Record<string, unknown> {
  if (typeof data !== 'string' || data.length > MAX_FRAME_LENGTH)
    throw new Error();
  const value: unknown = JSON.parse(data);
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error();
  return value as Record<string, unknown>;
}
