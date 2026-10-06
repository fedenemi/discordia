import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayUnreadLiveAdapter } from './gatewayUnreadLiveAdapter';
import {
  TestSocket,
  otherServerId,
  serverId,
  session,
  subscriptionId,
} from './unreadLive.test-support';
import { wireFixture } from './unreadLive.fixtures.test-support';

const readyFixture = wireFixture('valid/server-ready.json');
const invalidation = wireFixture('valid/server-invalidate.json');
const revoked = wireFixture('valid/server-scope-revoked.json');
const recovery = wireFixture('valid/server-recovery-required.json');
const scopedRecovery = wireFixture(
  'valid/server-recovery-required-scoped.json',
);
const heartbeat = wireFixture('valid/server-heartbeat.json');
const idle = wireFixture('valid/server-heartbeat-idle.json');
const denied = wireFixture('valid/server-error.json');
const malformed = wireFixture('invalid/raw-malformed-json.json');

beforeEach(() => {
  vi.useFakeTimers();
  TestSocket.instances = [];
  vi.stubGlobal('WebSocket', TestSocket);
  setActiveSession(session);
});
afterEach(() => {
  clearActiveSession();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function open() {
  const listener = { onControl: vi.fn(), onStatus: vi.fn(), onError: vi.fn() };
  const controller = new AbortController();
  const socketFactory = vi.fn((url: string, token: string) => {
    expect(token).toBe(session.accessToken);
    return new TestSocket(url) as unknown as WebSocket;
  });
  const adapter = createGatewayUnreadLiveAdapter(
    'https://gateway.test/api/v1',
    socketFactory,
  );
  const connection = adapter.connect(listener, controller.signal);
  connection.setScopes([serverId], '7');
  const socket = TestSocket.instances[0];
  socket.open();
  socket.emit({ type: 'connected' });
  const command = socket.commands('notification.subscribe.v1')[0];
  const ready = { ...readyFixture, request_id: command.request_id };
  return { listener, controller, connection, socket, ready, command };
}

describe('Gateway unread live trust boundary (T2 / AC1,4,5,7)', () => {
  it('uses only Gateway /ws and waits for matching ready before reporting scopes', () => {
    const h = open();
    expect(h.socket.url).toBe('wss://gateway.test/ws');
    expect(h.command).toEqual({
      ...wireFixture('valid/client-subscribe.json'),
      request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(h.listener.onControl).not.toHaveBeenCalled();
    h.socket.emit(h.ready);
    expect(h.listener.onControl).toHaveBeenCalledExactlyOnceWith(h.ready);
    h.connection.close();
  });

  it.each([invalidation, revoked, recovery, scopedRecovery, heartbeat, idle])(
    'accepts the canonical $type control without translating counters to numbers',
    (frame) => {
      const h = open();
      h.socket.emit(h.ready);
      h.listener.onControl.mockClear();
      h.socket.emit(frame);
      expect(h.listener.onControl).toHaveBeenCalledExactlyOnceWith(frame);
      expect(h.listener.onError).not.toHaveBeenCalled();
      h.connection.close();
    },
  );

  it('accepts mixed admission and the requested denied scope without admitting it', () => {
    const h = open();
    h.connection.setScopes([serverId, otherServerId], '8');
    const command = h.socket.commands('notification.subscribe.v1').at(-1)!;
    h.socket.emit({
      ...denied,
      request_id: command.request_id,
      server_id: otherServerId,
    });
    h.socket.emit({
      ...h.ready,
      request_id: command.request_id,
      generation: '8',
    });
    expect(h.listener.onControl).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'invalid_scope',
        server_id: otherServerId,
      }),
    );
    expect(h.listener.onControl).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'notification.ready.v1',
        server_ids: [serverId],
      }),
    );
    h.connection.close();
  });

  it('emits canonical receipt ACK, scoped resync and unsubscribe commands', () => {
    const h = open();
    h.socket.emit(h.ready);
    h.socket.emit({ ...recovery, delivery_seq: '65' });
    h.connection.ack({ subscription_id: subscriptionId, delivery_seq: '65' });
    expect(h.socket.commands('notification.ack.v1').at(-1)).toEqual(
      wireFixture('valid/client-ack-recovery-receipt.json'),
    );
    h.connection.resync({
      subscription_id: subscriptionId,
      server_ids: [serverId],
    });
    expect(h.socket.commands('notification.resync.v1').at(-1)).toEqual(
      wireFixture('valid/client-resync.json'),
    );
    h.connection.setScopes([], '8');
    const command = h.socket.commands('notification.unsubscribe.v1')[0];
    expect(command).toEqual({
      ...wireFixture('valid/client-unsubscribe.json'),
      request_id: command.request_id,
    });
    const response = {
      ...wireFixture('valid/server-unsubscribed.json'),
      request_id: command.request_id,
    };
    h.socket.emit(response);
    expect(h.listener.onControl).toHaveBeenLastCalledWith(response);
    h.connection.close();
  });

  it.each([
    { ...invalidation, extra: true },
    {
      ...invalidation,
      server_id: serverId.toUpperCase().replace('000001', 'ABCDEF'),
    },
    { ...invalidation, delivery_seq: '0' },
    { ...invalidation, delivery_seq: '-1' },
    { ...invalidation, delivery_seq: '01' },
    { ...invalidation, delivery_seq: 1 },
    { ...invalidation, delivery_seq: '9223372036854775808' },
    { ...heartbeat, heartbeat_seq: '0' },
    { ...heartbeat, healthy: 'true' },
    { ...heartbeat, heartbeat_seq: undefined },
    { ...heartbeat, subscription_id: null },
    { ...recovery, reason: 'private-cause' },
    { ...recovery, server_ids: [serverId] },
    { ...scopedRecovery, server_ids: [] },
    { ...scopedRecovery, server_ids: [serverId, serverId] },
    {
      ...scopedRecovery,
      server_ids: Array.from(
        { length: 101 },
        (_, i) => `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      ),
    },
    { ...denied, code: 'unknown' },
    { ...denied, retryable: 'false' },
    { ...denied, server_id: undefined },
    { ...denied, code: 'feed_unavailable', server_id: serverId },
  ])('closes safely on malformed known controls: %j', (frame) => {
    const h = open();
    h.socket.emit(h.ready);
    h.listener.onControl.mockClear();
    h.socket.emit(frame);
    expect(h.listener.onControl).not.toHaveBeenCalled();
    expect(h.listener.onError).toHaveBeenCalled();
    expect(h.socket.close).toHaveBeenCalled();
    const messages = h.listener.onError.mock.calls.map(([error]) =>
      error instanceof Error ? error.message : String(error),
    );
    expect(messages.join(' ')).not.toContain('private-cause');
  });

  it('ignores a state-affecting control before matching readiness', () => {
    const h = open();
    h.socket.emit(invalidation);
    expect(h.listener.onControl).not.toHaveBeenCalled();
    h.connection.close();
  });

  it.each([
    { type: 'ready', mutation: { server_ids: [] } },
    { type: 'unsubscribed', mutation: { server_ids: [] } },
    { type: 'ready', mutation: { generation: '9223372036854775808' } },
    { type: 'unsubscribed', mutation: { generation: '9223372036854775808' } },
  ])(
    'rejects empty scopes and generation overflow in $type (R2 / AC4,5)',
    ({ type, mutation }) => {
      const h = open();
      let frame = h.ready;
      if (type === 'unsubscribed') {
        h.socket.emit(h.ready);
        h.connection.setScopes([], '8');
        const command = h.socket.commands('notification.unsubscribe.v1')[0];
        frame = {
          ...wireFixture('valid/server-unsubscribed.json'),
          request_id: command.request_id,
        };
      }
      h.listener.onControl.mockClear();
      h.socket.emit({ ...frame, ...mutation });
      expect(h.listener.onControl).not.toHaveBeenCalled();
      expect(h.listener.onError).toHaveBeenCalledTimes(1);
      expect(h.socket.close).toHaveBeenCalledTimes(1);
      expect(h.listener.onStatus).toHaveBeenLastCalledWith('closed');
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('rejects an overflowing requested generation and accepts the signed-64-bit maximum (R2 / AC5)', () => {
    const h = open();
    h.socket.emit(h.ready);
    h.connection.setScopes([serverId], '9223372036854775808');
    expect(h.listener.onError).toHaveBeenCalledTimes(1);
    expect(h.socket.commands('notification.subscribe.v1')).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    h.connection.setScopes([serverId], '9223372036854775807');
    const command = h.socket.commands('notification.subscribe.v1').at(-1)!;
    expect(command.generation).toBe('9223372036854775807');
    const response = {
      ...h.ready,
      request_id: command.request_id,
      generation: command.generation,
    };
    h.socket.emit(response);
    expect(h.listener.onControl).toHaveBeenLastCalledWith(response);
    expect(h.socket.commands('notification.subscribe.v1')).toHaveLength(2);
    h.connection.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['never opens', 'opens without connected'])(
    'fails a transport that %s at four seconds (R2 / AC4,6)',
    async (phase) => {
      const listener = {
        onControl: vi.fn(),
        onStatus: vi.fn(),
        onError: vi.fn(),
      };
      const adapter = createGatewayUnreadLiveAdapter(
        'https://gateway.test',
        (url) => new TestSocket(url) as unknown as WebSocket,
      );
      const connection = adapter.connect(
        listener,
        new AbortController().signal,
      );
      connection.setScopes([serverId], '7');
      const socket = TestSocket.instances[0];
      const lateMessage = socket.onmessage;
      if (phase === 'opens without connected') socket.open();
      await vi.advanceTimersByTimeAsync(3999);
      expect(listener.onError).not.toHaveBeenCalled();
      expect(socket.sent).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(listener.onError).toHaveBeenCalledTimes(1);
      expect(listener.onStatus).toHaveBeenLastCalledWith('closed');
      expect(socket.close).toHaveBeenCalledTimes(1);
      expect(socket.onmessage).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
      lateMessage?.({
        data: JSON.stringify({ type: 'connected' }),
      } as MessageEvent);
      await vi.advanceTimersByTimeAsync(20000);
      expect(listener.onControl).not.toHaveBeenCalled();
      expect(listener.onError).toHaveBeenCalledTimes(1);
      expect(socket.sent).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  describe.each(['awaiting response', 'retry scheduled'])(
    'terminal command errors while %s (R2 / AC4,6)',
    (phase) => {
      it.each(['invalid_scope', 'scope_limit', 'bad_request'])(
        'settles %s without retrying until a new generation',
        async (code) => {
          const h = open();
          if (phase === 'retry scheduled')
            await vi.advanceTimersByTimeAsync(4000);
          const response = {
            type: 'notification.error.v1',
            request_id: h.command.request_id,
            code,
            retryable: false,
            ...(code === 'invalid_scope' ? { server_id: serverId } : {}),
          };
          h.socket.emit(response);
          expect(h.listener.onControl).toHaveBeenCalledExactlyOnceWith(
            response,
          );
          expect(vi.getTimerCount()).toBe(0);
          await vi.advanceTimersByTimeAsync(20000);
          expect(h.socket.commands('notification.subscribe.v1')).toHaveLength(
            1,
          );
          expect(h.listener.onError).not.toHaveBeenCalled();
          expect(h.socket.close).not.toHaveBeenCalled();
          h.connection.setScopes([serverId], '7');
          expect(h.socket.commands('notification.subscribe.v1')).toHaveLength(
            1,
          );
          expect(vi.getTimerCount()).toBe(0);
          h.connection.setScopes([serverId], '8');
          const command = h.socket
            .commands('notification.subscribe.v1')
            .at(-1)!;
          expect(command.request_id).not.toBe(h.command.request_id);
          expect(h.socket.commands('notification.subscribe.v1')).toHaveLength(
            2,
          );
          h.socket.emit({
            ...h.ready,
            request_id: command.request_id,
            generation: '8',
          });
          h.connection.close();
          expect(vi.getTimerCount()).toBe(0);
        },
      );
    },
  );

  it('never opens a socket without an active authenticated session', () => {
    clearActiveSession();
    const socketFactory = vi.fn();
    const adapter = createGatewayUnreadLiveAdapter(
      'https://gateway.test',
      socketFactory,
    );
    expect(() =>
      adapter.connect(
        { onControl: vi.fn(), onStatus: vi.fn(), onError: vi.fn() },
        new AbortController().signal,
      ),
    ).toThrow();
    expect(socketFactory).not.toHaveBeenCalled();
  });

  it('ignores callbacks captured before a different session replaces this attempt', () => {
    const h = open();
    h.socket.emit(h.ready);
    h.listener.onControl.mockClear();
    setActiveSession({
      ...session,
      identity: {
        ...session.identity,
        sessionId: '13000000-0000-4000-8000-000000000002',
      },
    });
    h.socket.emit(invalidation);
    expect(h.listener.onControl).not.toHaveBeenCalled();
    h.connection.close();
  });

  it.each([
    malformed.raw_json_case as string,
    ' '.repeat(8192) + JSON.stringify(heartbeat),
  ])('rejects malformed JSON and frames above the UTF-8 8 KiB bound', (raw) => {
    const h = open();
    h.socket.emit(h.ready);
    h.listener.onControl.mockClear();
    h.socket.raw(raw);
    expect(h.listener.onControl).not.toHaveBeenCalled();
    expect(h.socket.close).toHaveBeenCalled();
  });

  it('ignores unknown types without degrading a healthy socket', () => {
    const h = open();
    h.socket.emit(h.ready);
    h.listener.onControl.mockClear();
    h.socket.emit({ type: 'message_created', content: 'irrelevant' });
    h.socket.emit({ type: 'notification.future.v2' });
    expect(h.listener.onControl).not.toHaveBeenCalled();
    expect(h.listener.onError).not.toHaveBeenCalled();
    expect(h.socket.close).not.toHaveBeenCalled();
    h.connection.close();
  });

  it('preserves signed-64-bit maxima and values above the safe-number range', () => {
    const h = open();
    h.socket.emit(h.ready);
    h.socket.emit({ ...invalidation, delivery_seq: '9223372036854775807' });
    expect(h.listener.onControl).toHaveBeenLastCalledWith(
      expect.objectContaining({ delivery_seq: '9223372036854775807' }),
    );
    h.connection.ack({
      subscription_id: subscriptionId,
      delivery_seq: '9223372036854775807',
    });
    expect(h.socket.commands('notification.ack.v1').at(-1)?.delivery_seq).toBe(
      '9223372036854775807',
    );
    h.connection.close();
  });

  it('ignores old request/generation/subscription controls and rejects unrequested scopes', () => {
    const h = open();
    h.socket.emit({ ...h.ready, generation: '6' });
    h.socket.emit({ ...h.ready, request_id: subscriptionId });
    expect(h.listener.onControl).not.toHaveBeenCalled();
    h.socket.emit(h.ready);
    h.listener.onControl.mockClear();
    h.socket.emit({
      ...invalidation,
      subscription_id: '30000000-0000-4000-8000-000000000002',
    });
    h.socket.emit({ ...invalidation, server_id: otherServerId });
    expect(h.listener.onControl).not.toHaveBeenCalled();
    h.connection.close();
  });

  it('does not forward ready containing a scope the client never requested', () => {
    const h = open();
    h.socket.emit({ ...h.ready, server_ids: [otherServerId] });
    expect(h.listener.onControl).not.toHaveBeenCalled();
    expect(h.listener.onError).toHaveBeenCalled();
  });

  it('pages subscriptions at 100 IDs, caps active scopes at 500, and confirms removal', () => {
    const h = open();
    h.socket.emit(h.ready);
    const ids = Array.from(
      { length: 500 },
      (_, i) => `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    );
    h.connection.setScopes(ids, '8');
    const pages = h.socket.commands('notification.subscribe.v1').slice(1);
    expect(pages.length).toBeGreaterThan(0);
    expect(
      pages.every((page) => (page.server_ids as string[]).length <= 100),
    ).toBe(true);
    const count = h.socket.sent.length;
    h.connection.setScopes(
      [...ids, '10000000-0000-4000-8000-000000000501'],
      '9',
    );
    expect(h.listener.onError).toHaveBeenCalled();
    expect(h.socket.sent).toHaveLength(count);
    h.connection.setScopes([], '10');
    const unsubscribe = h.socket.commands('notification.unsubscribe.v1')[0];
    expect(unsubscribe).toBeDefined();
    h.socket.emit({
      ...unsubscribe,
      type: 'notification.unsubscribed.v1',
      subscription_id: subscriptionId,
    });
    expect(h.listener.onControl).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'notification.unsubscribed.v1' }),
    );
    h.connection.close();
  });

  it('retries an unanswered command only three times with unchanged ID and body', async () => {
    const h = open();
    for (const delay of [250, 1000, 4000]) {
      await vi.advanceTimersByTimeAsync(4000);
      const count = h.socket.commands('notification.subscribe.v1').length;
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(h.socket.commands('notification.subscribe.v1')).toHaveLength(
        count,
      );
      await vi.advanceTimersByTimeAsync(1);
      expect(h.socket.commands('notification.subscribe.v1').at(-1)).toEqual(
        h.command,
      );
    }
    await vi.advanceTimersByTimeAsync(4000);
    expect(h.socket.commands('notification.subscribe.v1')).toHaveLength(4);
    expect(h.listener.onError).toHaveBeenCalled();
    expect(h.socket.close).toHaveBeenCalled();
  });

  it('stops command retries after readiness and removes callbacks after abort', async () => {
    const h = open();
    h.socket.emit(h.ready);
    await vi.advanceTimersByTimeAsync(20000);
    expect(h.socket.commands('notification.subscribe.v1')).toHaveLength(1);
    const late = h.socket.onmessage;
    h.controller.abort();
    h.listener.onControl.mockClear();
    late?.({ data: JSON.stringify(invalidation) } as MessageEvent);
    await vi.advanceTimersByTimeAsync(30000);
    expect(h.socket.close).toHaveBeenCalled();
    expect(h.listener.onControl).not.toHaveBeenCalled();
    expect(h.socket.onmessage).toBeNull();
  });
});
