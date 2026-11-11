import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession } from '../auth/activeSession';
import { FakeSocket, id, login } from '../directMessages/fixtures.test-support';
import { createGatewayPresenceAdapter } from './gateway';
import { parsePresenceFrame } from './protocol';

beforeEach(() => login());
afterEach(() => clearActiveSession());
it('uses the platform credential handshake, dispatches only presence and cleans up on abort', () => {
  const socket = new FakeSocket();
  const open = vi.fn(() => socket as unknown as WebSocket);
  const listener = { frame: vi.fn(), closed: vi.fn() };
  const controller = new AbortController();
  const connection = createGatewayPresenceAdapter(
    'https://gateway.test/base',
    open,
  ).connect(listener, controller.signal);
  expect(open).toHaveBeenCalledWith('wss://gateway.test/ws', 'test-access');
  socket.receive({ type: 'connected' });
  socket.receive({ type: 'dm.ready.v1' });
  expect(listener.frame).toHaveBeenCalledTimes(1);
  connection.send({ type: 'presence.heartbeat.v1', active: false });
  expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual({
    type: 'presence.heartbeat.v1',
    active: false,
  });
  controller.abort();
  expect(socket.close).toHaveBeenCalledOnce();
  expect(
    [...socket.listeners.values()].every((listeners) => listeners.size === 0),
  ).toBe(true);
  expect(() =>
    connection.send({ type: 'presence.heartbeat.v1', active: true }),
  ).toThrow();
});
it('fails closed on malformed status, oversized data and socket failure', () => {
  for (const input of [
    {
      type: 'presence.snapshot.v1',
      subscription_id: id(9),
      sequence: '1',
      statuses: [{ user_id: id(2), status: 'invisible' }],
    },
    'x'.repeat(33_000),
  ]) {
    const socket = new FakeSocket();
    const listener = { frame: vi.fn(), closed: vi.fn() };
    createGatewayPresenceAdapter(
      'http://gateway.test',
      () => socket as unknown as WebSocket,
    ).connect(listener, new AbortController().signal);
    socket.receive(input);
    socket.emit('error');
    expect(listener.closed).toHaveBeenCalledOnce();
  }
});
it('refuses absent sessions and already aborted attempts', () => {
  const open = vi.fn();
  const adapter = createGatewayPresenceAdapter('http://gateway.test', open);
  const listener = { frame: vi.fn(), closed: vi.fn() };
  const controller = new AbortController();
  controller.abort();
  expect(() => adapter.connect(listener, controller.signal)).toThrow();
  clearActiveSession();
  expect(() =>
    adapter.connect(listener, new AbortController().signal),
  ).toThrow();
  expect(open).not.toHaveBeenCalled();
});
it('validates timing, sequences, duplicate UUIDs and visible status vocabulary', () => {
  expect(
    parsePresenceFrame({
      type: 'presence.unsubscribed.v1',
      subscription_id: id(1),
    }),
  ).toMatchObject({ subscription_id: id(1) });
  expect(() =>
    parsePresenceFrame({
      type: 'presence.heartbeat_ack.v1',
      heartbeat_interval_seconds: 30,
      lease_timeout_seconds: 30,
      idle_timeout_seconds: 300,
    }),
  ).toThrow();
  const frame = {
    type: 'presence.snapshot.v1',
    subscription_id: id(1),
    sequence: '1',
    statuses: [{ user_id: id(2), status: 'online' }],
  };
  expect(() =>
    parsePresenceFrame({
      ...frame,
      statuses: [...frame.statuses, ...frame.statuses],
    }),
  ).toThrow();
  expect(() => parsePresenceFrame({ ...frame, sequence: 1 })).toThrow();
  expect(() => parsePresenceFrame({ ...frame, sequence: '0' })).toThrow();
  expect(() =>
    parsePresenceFrame({ ...frame, subscription_id: 'bad' }),
  ).toThrow();
  expect(() => parsePresenceFrame({ type: 'presence.unknown.v1' })).toThrow();
  expect(() => parsePresenceFrame(null)).toThrow();
});
