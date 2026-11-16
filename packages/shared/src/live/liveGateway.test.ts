import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  TestSocket,
  otherServerId,
  serverId,
  session,
} from '../notifications/unreadLive.test-support';
import { createLiveGateway } from './liveGateway';

const stops: Array<() => void> = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  TestSocket.instances = [];
  setActiveSession(session);
});
afterEach(() => {
  // A started gateway follows the shared session store until it is stopped.
  stops.splice(0).forEach((stop) => stop());
  clearActiveSession();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function start() {
  const tokens: string[] = [];
  const gateway = createLiveGateway(
    'https://gateway.test/api/v1',
    (url, token) => {
      tokens.push(token);
      return new TestSocket(url) as unknown as WebSocket;
    },
  );
  const resync = vi.fn();
  const created = vi.fn();
  gateway.onResync(resync);
  gateway.onEvent('server.role.created', created);
  const stop = gateway.start();
  stops.push(stop);
  return { gateway, resync, created, stop, tokens };
}

function ready(socket = TestSocket.instances.at(-1)!, liveSeq = '7') {
  socket.open();
  socket.emit({ type: 'connected' });
  socket.emit({
    type: 'gateway.ready.v1',
    servers: [
      { server_id: serverId, membership_id: otherServerId, live_seq: liveSeq },
    ],
    staff: false,
    heartbeat_seconds: 30,
  });
  return socket;
}

function role(seq: string, server = serverId) {
  return {
    type: 'gateway.dispatch.v1',
    event: 'server.role.created',
    server_id: server,
    seq,
    data: { role: { name: 'Mods' } },
  };
}

it('identifies on the Gateway socket and requests one baseline re-read when ready', () => {
  const h = start();
  expect(h.gateway.status()).toBe('connecting');
  const socket = ready();
  expect(socket.url).toBe('wss://gateway.test/ws');
  expect(h.tokens).toEqual([session.accessToken]);
  expect(socket.commands('gateway.identify.v1')).toEqual([
    { type: 'gateway.identify.v1' },
  ]);
  expect(h.gateway.status()).toBe('ready');
  expect(h.resync).toHaveBeenCalledExactlyOnceWith({});
});

it('hands the owner payload to subscribers and ignores unknown events and frames', () => {
  const h = start();
  const socket = ready();
  socket.emit(role('8'));
  socket.emit({ ...role('9'), event: 'server.future.event' });
  socket.emit({ type: 'future.frame.v9', anything: true });
  expect(h.created).toHaveBeenCalledExactlyOnceWith({
    event: 'server.role.created',
    serverId,
    data: { role: { name: 'Mods' } },
  });
  expect(h.gateway.status()).toBe('ready');
});

it('ignores duplicates and turns a sequence that went backwards into a server resync', () => {
  const h = start();
  const socket = ready();
  socket.emit(role('9223372036854775806'));
  socket.emit(role('9223372036854775806'));
  expect(h.created).toHaveBeenCalledTimes(1);
  socket.emit(role('8'));
  expect(h.created).toHaveBeenCalledTimes(1);
  expect(h.resync).toHaveBeenLastCalledWith({ serverId });
  // A server joined after ready has no baseline; its first event is accepted.
  socket.emit(role('1', otherServerId));
  expect(h.created).toHaveBeenCalledTimes(2);
});

it('forwards server-requested resyncs with their scope', () => {
  const h = start();
  const socket = ready();
  socket.emit({ type: 'gateway.resync.v1', server_id: serverId });
  socket.emit({ type: 'gateway.resync.v1', all: true });
  expect(h.resync.mock.calls).toEqual([[{}], [{ serverId }], [{}]]);
});

it.each([
  { type: 'error', code: 'delivery_unavailable', message: 'x' },
  { type: 'gateway.resync.v1' },
  { type: 'gateway.dispatch.v1', event: 'a.b', data: [] },
  { type: 'gateway.dispatch.v1', event: 'a.b', data: {}, seq: '5' },
  {
    type: 'gateway.ready.v1',
    servers: [{ server_id: 'no', live_seq: '1' }],
    heartbeat_seconds: 30,
  },
])('reconnects after an untrusted frame instead of continuing: %j', (frame) => {
  const h = start();
  const socket = ready();
  socket.emit(frame);
  expect(socket.close).toHaveBeenCalled();
  expect(h.gateway.status()).toBe('reconnecting');
});

it('backs off 1, 2, 4, 8 then 30 seconds and re-reads everything after reconnecting', () => {
  const h = start();
  ready().emit({ type: 'error' });
  for (const delay of [1000, 2000, 4000, 8000, 30_000, 30_000]) {
    const before = TestSocket.instances.length;
    vi.advanceTimersByTime(delay - 1);
    expect(TestSocket.instances).toHaveLength(before);
    vi.advanceTimersByTime(1);
    expect(TestSocket.instances).toHaveLength(before + 1);
    TestSocket.instances.at(-1)!.close();
  }
  vi.advanceTimersByTime(30_000);
  h.resync.mockClear();
  ready();
  expect(h.gateway.status()).toBe('ready');
  expect(h.resync).toHaveBeenCalledExactlyOnceWith({});
  TestSocket.instances.at(-1)!.close();
  vi.advanceTimersByTime(1000);
  expect(TestSocket.instances.at(-1)!.readyState).toBe(TestSocket.CONNECTING);
});

it('drops a connection that never becomes ready or stops acknowledging heartbeats', () => {
  const h = start();
  const stalled = TestSocket.instances[0]!;
  vi.advanceTimersByTime(10_000);
  expect(stalled.close).toHaveBeenCalled();
  vi.advanceTimersByTime(1000);
  const socket = ready();
  vi.advanceTimersByTime(30_000);
  expect(socket.commands('gateway.heartbeat.v1')).toHaveLength(1);
  socket.emit({ type: 'gateway.heartbeat_ack.v1' });
  vi.advanceTimersByTime(30_000);
  expect(h.gateway.status()).toBe('ready');
  vi.advanceTimersByTime(10_000);
  expect(socket.close).toHaveBeenCalled();
  expect(h.gateway.status()).toBe('reconnecting');
});

it('reconnects with a renewed token and stops completely on logout', () => {
  const h = start();
  const first = ready();
  const statuses: string[] = [];
  h.gateway.onStatus(() => statuses.push(h.gateway.status()));
  setActiveSession({ ...session, accessToken: 'renewed-test-token' });
  expect(first.close).toHaveBeenCalled();
  expect(h.tokens).toEqual([session.accessToken, 'renewed-test-token']);
  const second = ready();
  clearActiveSession();
  expect(second.close).toHaveBeenCalled();
  expect(h.gateway.status()).toBe('idle');
  vi.advanceTimersByTime(60_000);
  expect(TestSocket.instances).toHaveLength(2);
  expect(statuses.at(-1)).toBe('idle');
  h.stop();
});

it('opens no socket without a session and releases listeners on stop', () => {
  clearActiveSession();
  const h = start();
  expect(TestSocket.instances).toHaveLength(0);
  expect(h.gateway.status()).toBe('idle');
  h.stop();
  setActiveSession(session);
  expect(TestSocket.instances).toHaveLength(0);
});
