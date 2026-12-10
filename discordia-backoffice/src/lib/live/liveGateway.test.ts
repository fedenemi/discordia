import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createLiveGateway, liveSocketUrl, type LiveSocket } from './liveGateway';

class FakeSocket implements LiveSocket {
  sent: string[] = [];
  closed = false;
  onmessage: WebSocket['onmessage'] = null;
  onerror: WebSocket['onerror'] = null;
  onclose: WebSocket['onclose'] = null;
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
  receive(frame: unknown) {
    this.onmessage?.call(
      this as unknown as WebSocket,
      { data: typeof frame === 'string' ? frame : JSON.stringify(frame) } as MessageEvent,
    );
  }
}

function harness(initialToken: string | null = 'token-1') {
  let token = initialToken;
  const listeners = new Set<() => void>();
  const sockets: FakeSocket[] = [];
  const opened: { url: string; token: string }[] = [];
  const gateway = createLiveGateway(
    'https://gateway.example/api',
    {
      subscribe: listener => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getSnapshot: () => ({ session: token ? { accessToken: token } : null }),
    },
    (url, bearer) => {
      opened.push({ url, token: bearer });
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
  );
  return {
    gateway,
    sockets,
    opened,
    setToken(next: string | null) {
      token = next;
      listeners.forEach(listener => listener());
    },
    /** Complete the handshake on the newest socket. */
    ready() {
      const socket = sockets.at(-1)!;
      socket.receive({ type: 'connected' });
      socket.receive({ type: 'gateway.ready.v1', servers: [], heartbeat_seconds: 30 });
      return socket;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('derives the socket address from the API prefix', () => {
  expect(liveSocketUrl('https://gateway.example/api')).toBe('wss://gateway.example/ws');
  expect(liveSocketUrl('http://127.0.0.1:5173/api')).toBe('ws://127.0.0.1:5173/ws');
});

it('identifies, reports ready with one re-read, and delivers events by name', () => {
  const test = harness();
  const resync = vi.fn();
  const accounts = vi.fn();
  test.gateway.onResync(resync);
  test.gateway.onEvent('staff.accounts.changed', accounts);
  const stop = test.gateway.start();
  expect(test.opened).toEqual([{ url: 'wss://gateway.example/ws', token: 'token-1' }]);
  expect(test.gateway.status()).toBe('connecting');

  const socket = test.ready();
  expect(JSON.parse(String(socket.sent[0]))).toEqual({ type: 'gateway.identify.v1' });
  expect(test.gateway.status()).toBe('ready');
  expect(resync).toHaveBeenCalledTimes(1);

  socket.receive({
    type: 'gateway.dispatch.v1',
    event: 'staff.accounts.changed',
    data: { user_id: 'someone' },
  });
  socket.receive({
    type: 'gateway.dispatch.v1',
    event: 'staff.servers.changed',
    data: {},
  });
  socket.receive({ type: 'gateway.future_frame.v9' });
  expect(accounts).toHaveBeenCalledTimes(1);
  socket.receive({ type: 'gateway.resync.v1', all: true });
  expect(resync).toHaveBeenCalledTimes(2);

  stop();
  expect(socket.closed).toBe(true);
  expect(test.gateway.status()).toBe('idle');
});

it('reconnects with backoff after a drop and asks for a re-read once ready again', () => {
  const test = harness();
  const resync = vi.fn();
  test.gateway.onResync(resync);
  test.gateway.start();
  const first = test.ready();
  first.onclose?.call(first as unknown as WebSocket, {} as CloseEvent);
  expect(test.gateway.status()).toBe('reconnecting');
  vi.advanceTimersByTime(999);
  expect(test.sockets).toHaveLength(1);
  vi.advanceTimersByTime(1);
  expect(test.sockets).toHaveLength(2);
  test.ready();
  expect(test.gateway.status()).toBe('ready');
  expect(resync).toHaveBeenCalledTimes(2);
});

it('starts over on a frame it cannot trust and on a missed heartbeat acknowledgement', () => {
  const test = harness();
  test.gateway.start();
  test.ready().receive('not json');
  expect(test.gateway.status()).toBe('reconnecting');
  vi.advanceTimersByTime(1000);
  const second = test.ready();
  vi.advanceTimersByTime(30_000);
  expect(JSON.parse(second.sent.at(-1)!)).toEqual({ type: 'gateway.heartbeat.v1' });
  vi.advanceTimersByTime(10_000);
  expect(second.closed).toBe(true);
  expect(test.gateway.status()).toBe('reconnecting');
});

it('keeps the socket while the heartbeat is acknowledged', () => {
  const test = harness();
  test.gateway.start();
  const socket = test.ready();
  vi.advanceTimersByTime(30_000);
  socket.receive({ type: 'gateway.heartbeat_ack.v1' });
  vi.advanceTimersByTime(25_000);
  expect(socket.closed).toBe(false);
  expect(test.gateway.status()).toBe('ready');
});

it('follows the session: renewed token reconnects, logout closes without retrying', () => {
  const test = harness(null);
  test.gateway.start();
  expect(test.sockets).toHaveLength(0);
  test.setToken('token-1');
  const first = test.ready();
  test.setToken('token-1');
  expect(test.sockets).toHaveLength(1);
  test.setToken('token-2');
  expect(first.closed).toBe(true);
  expect(test.opened.at(-1)?.token).toBe('token-2');
  test.setToken(null);
  expect(test.sockets.at(-1)?.closed).toBe(true);
  expect(test.gateway.status()).toBe('idle');
  vi.advanceTimersByTime(120_000);
  expect(test.sockets).toHaveLength(2);
});
