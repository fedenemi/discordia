import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  TestSocket,
  serverId,
  session,
} from '../notifications/unreadLive.test-support';
import { createGatewaySettingsLiveAdapter } from './settingsLive';
beforeEach(() => {
  vi.useFakeTimers();
  TestSocket.instances = [];
  setActiveSession(session);
});
afterEach(() => {
  clearActiveSession();
  vi.useRealTimers();
});
function harness(ids = [serverId]) {
  const listener = {
    ready: vi.fn(),
    invalidated: vi.fn(),
    unavailable: vi.fn(),
    failed: vi.fn(),
  };
  const controller = new AbortController();
  createGatewaySettingsLiveAdapter(
    'https://gateway.test/api/v1',
    (url, token) => {
      expect(token).toBe(session.accessToken);
      return new TestSocket(url) as unknown as WebSocket;
    },
  ).connect(ids, listener, controller.signal);
  const socket = TestSocket.instances.at(-1)!;
  socket.open();
  socket.emit({ type: 'connected' });
  return { listener, controller, socket };
}
it('uses Gateway and sends 100-ID batches across a 500-scope socket', () => {
  const ids = Array.from(
    { length: 500 },
    (_, i) => `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
  );
  const h = harness(ids);
  expect(h.socket.url).toBe('wss://gateway.test/ws');
  expect(
    h.socket
      .commands('server.settings.subscribe.v1')
      .map((c) => (c.server_ids as string[]).length),
  ).toEqual([100, 100, 100, 100, 100]);
  h.controller.abort();
  expect(h.socket.readyState).toBe(3);
});
it('validates complete controls and preserves lossless revisions', () => {
  const h = harness();
  h.socket.emit({
    type: 'server.settings.ready.v1',
    server_id: serverId,
    settings_version: '9007199254740993',
  });
  h.socket.emit({
    type: 'server.settings.invalidated.v1',
    server_id: serverId,
    settings_version: '9223372036854775807',
  });
  expect(h.listener.ready).toHaveBeenCalledWith(serverId, '9007199254740993');
  expect(h.listener.invalidated).toHaveBeenCalledWith(
    serverId,
    '9223372036854775807',
  );
  vi.advanceTimersByTime(10_000);
  expect(h.listener.failed).not.toHaveBeenCalled();
});
it.each([0, '0', '01', '9223372036854775808', null])(
  'rejects malformed settings revision %s',
  (revision) => {
    const h = harness();
    h.socket.emit({
      type: 'server.settings.ready.v1',
      server_id: serverId,
      settings_version: revision,
    });
    expect(h.listener.failed).toHaveBeenCalledTimes(1);
    expect(h.listener.ready).not.toHaveBeenCalled();
  },
);
it('requires ready before invalidation and rejects extra fields', () => {
  const h = harness();
  h.socket.emit({
    type: 'server.settings.invalidated.v1',
    server_id: serverId,
    settings_version: '7',
  });
  expect(h.listener.failed).toHaveBeenCalledTimes(1);
  const extra = harness();
  extra.socket.emit({
    type: 'server.settings.ready.v1',
    server_id: serverId,
    settings_version: '7',
    can_manage: true,
  });
  expect(extra.listener.failed).toHaveBeenCalledTimes(1);
});
it('keeps denial scoped and never treats transport errors as confirmed denial', () => {
  const h = harness();
  h.socket.emit({
    type: 'server.settings.unavailable.v1',
    server_id: serverId,
  });
  expect(h.listener.unavailable).toHaveBeenCalledWith(serverId);
  expect(h.listener.failed).not.toHaveBeenCalled();
  const failed = harness();
  failed.socket.emit({
    type: 'error',
    code: 'delivery_unavailable',
    server_id: serverId,
  });
  expect(failed.listener.failed).toHaveBeenCalledTimes(1);
  expect(failed.listener.unavailable).not.toHaveBeenCalled();
});
it('bounds readiness and suppresses callbacks after cancellation', () => {
  const h = harness();
  vi.advanceTimersByTime(10_000);
  expect(h.listener.failed).toHaveBeenCalledTimes(1);
  const cancelled = harness();
  cancelled.controller.abort();
  vi.advanceTimersByTime(20_000);
  expect(cancelled.listener.failed).not.toHaveBeenCalled();
});
it('rejects invalid subscription sets without opening a socket', () => {
  const listener = {
    ready: vi.fn(),
    invalidated: vi.fn(),
    unavailable: vi.fn(),
    failed: vi.fn(),
  };
  const adapter = createGatewaySettingsLiveAdapter('https://gateway.test');
  adapter.connect([serverId, serverId], listener, new AbortController().signal);
  adapter.connect([], listener, new AbortController().signal);
  expect(listener.failed).toHaveBeenCalledTimes(2);
});
