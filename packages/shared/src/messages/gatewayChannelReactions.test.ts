import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayChannelMessagesAdapter } from './gatewayChannelMessagesAdapter';
import type { SetChannelReaction } from './channelReactions';
import type { ChannelMessagesListener } from './channelMessages';

const id = (n: number) => `${n}1111111-1111-4111-8111-111111111111`;
const command: SetChannelReaction = {
  requestId: id(5),
  channelId: id(2),
  messageId: id(3),
  emoji: { kind: 'unicode', value: '👍' },
  reacted: true,
};
const wire = {
  channel_id: id(2),
  message_id: id(3),
  sequence: 4,
  emoji: command.emoji,
  count: 1,
  user_id: id(1),
  reacted_by_user: true,
  reactions_revision: 1,
};
class Socket {
  static OPEN = 1;
  readyState = 1;
  sent: Record<string, unknown>[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  send(value: string) {
    this.sent.push(JSON.parse(value));
  }
  close = vi.fn(() => {
    this.readyState = 3;
    this.onclose?.();
  });
  emit(value: unknown) {
    this.onmessage?.({ data: JSON.stringify(value) } as MessageEvent);
  }
}
async function connect() {
  const socket = new Socket();
  const listener = {
    onStatus: vi.fn(),
    onError: vi.fn(),
    onMessage: vi.fn(),
    onReaction: vi.fn(),
  } satisfies ChannelMessagesListener;
  const adapter = createGatewayChannelMessagesAdapter(
    'https://gateway.test',
    () => socket as unknown as WebSocket,
  );
  const opening = adapter.connect(
    { serverId: id(4), channelId: id(2) },
    listener,
  );
  socket.emit({ type: 'connected' });
  socket.emit({ type: 'subscribed', channel_id: id(2) });
  return { connection: await opening, socket, listener };
}
beforeEach(() => {
  vi.stubGlobal('WebSocket', Socket);
  setActiveSession({
    accessToken: 'test',
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2099-01-01T00:00:00Z',
    sessionExpiresAt: '2099-01-02T00:00:00Z',
    identity: { userId: id(1), sessionId: id(6), isStaff: false },
  });
});
afterEach(() => {
  clearActiveSession();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Gateway reaction commands', () => {
  it.each([true, false])(
    'sends desired state %s with only trusted contract fields',
    async (reacted) => {
      const { connection, socket, listener } = await connect();
      const result = connection.setReaction!({ ...command, reacted });
      expect(socket.sent.at(-1)).toEqual({
        type: reacted ? 'add_reaction' : 'remove_reaction',
        request_id: command.requestId,
        channel_id: command.channelId,
        message_id: command.messageId,
        emoji: command.emoji,
      });
      socket.emit({ type: 'message_reaction_ack', request_id: id(7), ...wire });
      expect(listener.onReaction).not.toHaveBeenCalled();
      socket.emit({
        type: 'message_reaction_updated',
        ...wire,
        reacted_by_user: reacted,
        count: reacted ? 1 : 0,
      });
      socket.emit({
        type: 'message_reaction_ack',
        request_id: command.requestId,
        ...wire,
        reacted_by_user: reacted,
        count: reacted ? 1 : 0,
      });
      await expect(result).resolves.toMatchObject({
        reactedByUser: reacted,
        own: true,
      });
      socket.emit({
        type: 'message_reaction_ack',
        request_id: command.requestId,
        ...wire,
      });
      expect(listener.onReaction).toHaveBeenCalledTimes(2);
      connection.close();
    },
  );
  it.each([
    'forbidden',
    'invalid_format',
    'not_found',
    'reaction_unavailable',
    'server_suspended',
  ])(
    'keeps correlated %s local and ignores upstream text and other request IDs',
    async (code) => {
      const { connection, socket, listener } = await connect();
      const result = connection.setReaction!(command);
      socket.emit({
        type: 'error',
        code,
        request_id: id(7),
        message: 'sensitive upstream detail',
      });
      expect(listener.onError).not.toHaveBeenCalled();
      socket.emit({
        type: 'error',
        code,
        request_id: command.requestId,
        message: 'sensitive upstream detail',
      });
      await expect(result).rejects.not.toThrow('sensitive upstream detail');
      expect(listener.onError).not.toHaveBeenCalled();
      expect(socket.close).not.toHaveBeenCalled();
      const retry = connection.setReaction!({ ...command, requestId: id(8) });
      socket.emit({ type: 'message_reaction_ack', request_id: id(8), ...wire });
      await expect(retry).resolves.toMatchObject({ count: 1 });
      connection.close();
    },
  );
  it('shares exclusion with sends and mutations and accepts foreign actor broadcasts', async () => {
    const { connection, socket, listener } = await connect();
    const pending = connection.setReaction!(command);
    await expect(connection.setReaction!(command)).rejects.toMatchObject({
      code: 'unavailable',
    });
    await expect(
      connection.delete!({ channelId: id(2), messageId: id(3) }),
    ).rejects.toMatchObject({ code: 'unavailable' });
    await expect(
      connection.send({
        serverId: id(4),
        channelId: id(2),
        clientMessageId: id(9),
        content: 'draft',
      }),
    ).rejects.toMatchObject({ code: 'unavailable' });
    socket.emit({
      type: 'message_reaction_updated',
      ...wire,
      user_id: id(7),
      reactions_revision: 2,
      count: 2,
    });
    expect(listener.onReaction).toHaveBeenCalledWith(
      expect.objectContaining({ own: false, count: 2 }),
    );
    socket.emit({
      type: 'message_reaction_ack',
      request_id: command.requestId,
      ...wire,
    });
    await pending;
    connection.close();
  });
  it.each([
    'timeout',
    'disconnect',
    'malformed',
    'wrong actor',
    'wrong message',
    'wrong desired state',
  ])('treats %s as uncertain and retires late responses', async (failure) => {
    vi.useFakeTimers();
    const { connection, socket, listener } = await connect();
    const pending = connection.setReaction!(command);
    const rejected = expect(pending).rejects.toBeDefined();
    if (failure === 'timeout') await vi.advanceTimersByTimeAsync(10_000);
    else if (failure === 'disconnect') socket.onclose?.();
    else
      socket.emit({
        type: 'message_reaction_ack',
        request_id: command.requestId,
        ...wire,
        ...(failure === 'malformed'
          ? { count: -1 }
          : failure === 'wrong actor'
            ? { user_id: id(7) }
            : failure === 'wrong message'
              ? { message_id: id(7) }
              : { reacted_by_user: false }),
      });
    await rejected;
    socket.emit({
      type: 'message_reaction_ack',
      request_id: command.requestId,
      ...wire,
    });
    expect(listener.onReaction).not.toHaveBeenCalled();
    expect(socket.close).toHaveBeenCalled();
  });
  it('keeps the durable ACK after correlated publication failure without rejecting a later command as forbidden', async () => {
    const { connection, socket, listener } = await connect();
    const pending = connection.setReaction!(command);
    socket.emit({
      type: 'message_reaction_ack',
      request_id: command.requestId,
      ...wire,
    });
    await expect(pending).resolves.toMatchObject({ count: 1 });
    const next = connection.setReaction!({
      ...command,
      requestId: id(8),
      reacted: false,
    });
    const rejected = expect(next).rejects.toBeDefined();
    socket.emit({
      type: 'error',
      code: 'forbidden',
      request_id: command.requestId,
    });
    expect(socket.close).not.toHaveBeenCalled();
    socket.emit({
      type: 'error',
      code: 'delivery_unavailable',
      request_id: command.requestId,
    });
    await rejected;
    expect(listener.onReaction).toHaveBeenCalledTimes(1);
    expect(listener.onError).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'delivery_failed' }),
    );
  });
});
