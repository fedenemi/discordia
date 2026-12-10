import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  TestSocket,
  session,
  serverId,
} from '../notifications/unreadLive.test-support';
import { createGatewayNavigationLiveAdapter } from './navigationLive';

beforeEach(() => {
  vi.useFakeTimers();
  TestSocket.instances = [];
  setActiveSession(session);
});
afterEach(() => {
  clearActiveSession();
  vi.useRealTimers();
});

function open() {
  const listener = { ready: vi.fn(), invalidated: vi.fn(), failed: vi.fn() };
  const controller = new AbortController();
  createGatewayNavigationLiveAdapter(
    'https://gateway.test/api/v1',
    (url, token) => {
      expect(token).toBe(session.accessToken);
      return new TestSocket(url) as unknown as WebSocket;
    },
  ).connect(serverId, listener, controller.signal);
  const socket = TestSocket.instances.at(-1)!;
  socket.open();
  socket.emit({ type: 'connected' });
  return { listener, controller, socket };
}

it('subscribes through Gateway and preserves revisions beyond JavaScript safe integers', () => {
  const h = open();
  expect(h.socket.url).toBe('wss://gateway.test/ws');
  expect(h.socket.commands('server.navigation.subscribe.v1')).toEqual([
    { type: 'server.navigation.subscribe.v1', server_id: serverId },
  ]);
  h.socket.emit({
    type: 'server.navigation.ready.v1',
    server_id: serverId,
    access_version: '9007199254740993',
  });
  h.socket.emit({
    type: 'server.navigation.invalidated.v1',
    server_id: serverId,
    access_version: '9223372036854775807',
  });
  expect(h.listener.ready).toHaveBeenCalledWith('9007199254740993');
  expect(h.listener.invalidated).toHaveBeenCalledWith('9223372036854775807');
  h.controller.abort();
  expect(h.socket.readyState).toBe(3);
});

it.each(['0', '01', 2, '9223372036854775808', '-1'])(
  'rejects invalid wire revisions %s',
  (revision) => {
    const h = open();
    h.socket.emit({
      type: 'server.navigation.ready.v1',
      server_id: serverId,
      access_version: revision,
    });
    expect(h.listener.ready).not.toHaveBeenCalled();
    expect(h.listener.failed).toHaveBeenCalledWith(false);
  },
);

it('rejects a different server and closes the socket', () => {
  const h = open();
  h.socket.emit({
    type: 'server.navigation.ready.v1',
    server_id: 'foreign',
    access_version: '1',
  });
  expect(h.listener.failed).toHaveBeenCalledWith(false);
});

it('bounds readiness and distinguishes confirmed denial from transport failure', () => {
  const h = open();
  vi.advanceTimersByTime(10_000);
  expect(h.listener.failed).toHaveBeenCalledExactlyOnceWith(false);
  const denied = open();
  denied.socket.emit({
    type: 'error',
    code: 'forbidden',
    message: 'private upstream detail',
  });
  expect(denied.listener.failed).toHaveBeenCalledExactlyOnceWith(
    true,
    'forbidden',
  );
});

it.each(['server_deleted', 'server_suspended'] as const)(
  'forwards the recognized %s reason',
  (code) => {
    const h = open();
    h.socket.emit({ type: 'error', code, message: 'Navigation unavailable' });
    expect(h.listener.failed).toHaveBeenCalledExactlyOnceWith(true, code);
  },
);

it('does not invent deletion on malformed frames or a generic policy close', () => {
  const malformed = open();
  malformed.socket.emit({ type: 'error', code: 'server_deleted' });
  expect(malformed.listener.failed).toHaveBeenCalledExactlyOnceWith(false);
  const other = open();
  other.socket.emit({
    type: 'error',
    code: 'server_deleted',
    message: 'Unavailable',
    server_id: 'foreign',
  });
  expect(other.listener.failed).toHaveBeenCalledExactlyOnceWith(false);
  const closed = open();
  closed.socket.onclose?.({ code: 1008 } as CloseEvent);
  expect(closed.listener.failed).toHaveBeenCalledExactlyOnceWith(true);
});
