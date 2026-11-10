import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  getActiveSession,
  setActiveSession,
} from '../auth/activeSession';
import { id, login } from '../directMessages/fixtures.test-support';
import type {
  PresenceCommand,
  PresenceFrame,
  PresenceListener,
} from './protocol';
import { PresenceSession } from './session';

let owner: PresenceSession;
let listener: PresenceListener;
let oldListeners: PresenceListener[];
const send = vi.fn<(command: PresenceCommand) => void>();
const close = vi.fn();
const ack: PresenceFrame = {
  type: 'presence.heartbeat_ack.v1',
  heartbeat_interval_seconds: 10,
  lease_timeout_seconds: 30,
  idle_timeout_seconds: 300,
};
beforeEach(() => {
  vi.useFakeTimers();
  login();
  send.mockReset();
  close.mockReset();
  oldListeners = [];
  owner = new PresenceSession({
    connect: vi.fn((next) => {
      listener = next;
      oldListeners.push(next);
      return { send, close };
    }),
  });
  owner.mount();
  owner.start();
});
afterEach(() => {
  owner.dispose();
  clearActiveSession();
  vi.useRealTimers();
});
function connected() {
  listener.frame({ type: 'connected' });
  listener.frame(ack);
}
function subscriptions() {
  return send.mock.calls
    .map(([command]) => command)
    .filter((command) => command.type === 'presence.subscribe.v1');
}
function event(
  type: 'snapshot' | 'changed' | 'unavailable',
  sequence: string,
  status = 'online',
  index = 0,
) {
  const sub = subscriptions()[index];
  listener.frame({
    type: `presence.${type}.v1`,
    subscription_id: sub.subscription_id,
    sequence,
    statuses:
      type === 'unavailable' ? [] : [{ user_id: sub.user_ids[0], status }],
  } as PresenceFrame);
}
it('coalesces interaction, negotiates timing and never treats heartbeat as interaction', () => {
  connected();
  expect(send).toHaveBeenLastCalledWith({
    type: 'presence.heartbeat.v1',
    active: true,
  });
  vi.advanceTimersByTime(10_000);
  expect(send).toHaveBeenLastCalledWith({
    type: 'presence.heartbeat.v1',
    active: false,
  });
  listener.frame(ack);
  for (let n = 0; n < 100; n++) owner.recordActivity();
  expect(send).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(10_000);
  expect(send).toHaveBeenLastCalledWith({
    type: 'presence.heartbeat.v1',
    active: true,
  });
  expect(owner.getSnapshot().idleTimeoutSeconds).toBe(300);
});
it('keeps hidden Web leases without recording activity and restores foreground activity', () => {
  connected();
  owner.recordActivity();
  owner.setForeground(false);
  owner.recordActivity();
  vi.advanceTimersByTime(10_000);
  expect(send).toHaveBeenLastCalledWith({
    type: 'presence.heartbeat.v1',
    active: false,
  });
  listener.frame(ack);
  owner.setForeground(true);
  vi.advanceTimersByTime(10_000);
  expect(send).toHaveBeenLastCalledWith({
    type: 'presence.heartbeat.v1',
    active: true,
  });
});
it('requires a baseline, ignores stale sequences and repairs gaps without inventing offline', () => {
  owner.observe([id(2), id(3)]);
  connected();
  expect(owner.getSnapshot().statuses.size).toBe(0);
  event('snapshot', '9007199254740993');
  expect(owner.getSnapshot().statuses.get(id(2))).toBe('online');
  expect(owner.getSnapshot().statuses.get(id(3))).toBe('offline');
  event('changed', '9007199254740992', 'offline');
  expect(owner.getSnapshot().statuses.get(id(2))).toBe('online');
  event('changed', '9007199254740995', 'idle');
  expect(owner.getSnapshot().statuses.size).toBe(0);
  expect(subscriptions()).toHaveLength(2);
  event('snapshot', '9007199254740996', 'idle');
  expect(owner.getSnapshot().statuses.get(id(2))).toBe('idle');
});
it('invalidates unavailable data until a new authoritative snapshot', () => {
  owner.observe([id(2)]);
  connected();
  event('snapshot', '1');
  event('unavailable', '2');
  expect(owner.getSnapshot().statuses.size).toBe(0);
  event('changed', '3', 'online');
  expect(owner.getSnapshot().statuses.size).toBe(0);
  event('snapshot', '4', 'offline');
  expect(owner.getSnapshot().statuses.get(id(2))).toBe('offline');
});
it('shares overlapping watches and releases subscriptions without retaining removed statuses', () => {
  const release = owner.observe([id(2), id(2)]);
  const keep = owner.observe([id(2)]);
  connected();
  event('snapshot', '1');
  expect(subscriptions()).toHaveLength(1);
  release();
  expect(owner.getSnapshot().statuses.get(id(2))).toBe('online');
  keep();
  expect(owner.getSnapshot().statuses.size).toBe(0);
  expect(send).toHaveBeenLastCalledWith({
    type: 'presence.unsubscribe.v1',
    subscription_id: subscriptions()[0].subscription_id,
  });
  event('changed', '2');
  expect(owner.getSnapshot().statuses.size).toBe(0);
});
it('bounds batches, marks overflow unknown and rejects invalid UUIDs', () => {
  expect(() => owner.observe(['invalid'])).toThrow();
  owner.observe(Array.from({ length: 501 }, (_, n) => id(n + 10)));
  connected();
  expect(subscriptions()).toHaveLength(10);
  expect(subscriptions().every((sub) => sub.user_ids.length === 50)).toBe(true);
  expect(owner.getSnapshot().limited).toBe(true);
  expect(owner.getSnapshot().statuses.has(id(510))).toBe(false);
});
it('retires attempts on errors and rejects late frames after reconnect or logout', () => {
  owner.observe([id(2)]);
  connected();
  event('snapshot', '1');
  const old = listener;
  listener.frame({ type: 'presence.error.v1', code: 'unavailable' });
  expect(owner.getSnapshot().statuses.size).toBe(0);
  vi.advanceTimersByTime(1000);
  connected();
  old.frame({ type: 'connected' });
  expect(oldListeners).toHaveLength(2);
  expect(subscriptions()).toHaveLength(2);
  event('snapshot', '1', 'idle', 1);
  expect(owner.getSnapshot().statuses.get(id(2))).toBe('idle');
  clearActiveSession();
  expect(owner.getSnapshot().statuses.size).toBe(0);
  listener.frame(ack);
  vi.advanceTimersByTime(60_000);
  expect(oldListeners).toHaveLength(2);
});
it('suspends Android leases, retains watches and resubscribes on foreground', () => {
  owner.observe([id(2)]);
  connected();
  owner.setForeground(false);
  owner.suspend();
  const count = send.mock.calls.length;
  vi.advanceTimersByTime(60_000);
  expect(send).toHaveBeenCalledTimes(count);
  expect(owner.getSnapshot().connection).toBe('suspended');
  owner.setForeground(true);
  owner.resume();
  connected();
  expect(subscriptions()).toHaveLength(2);
});
it('reconnects after missing handshake/ACK and preserves owner across token renewal', () => {
  vi.advanceTimersByTime(10_000);
  expect(owner.getSnapshot().connection).toBe('unavailable');
  vi.advanceTimersByTime(1000);
  connected();
  setActiveSession({ ...getActiveSession()!, accessToken: 'renewed' });
  vi.advanceTimersByTime(20_000);
  expect(owner.getSnapshot().connection).toBe('unavailable');
  vi.advanceTimersByTime(1000);
  expect(oldListeners).toHaveLength(3);
});
