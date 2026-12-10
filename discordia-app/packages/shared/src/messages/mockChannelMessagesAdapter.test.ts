import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setAuthenticatedUser,
} from '../auth/activeSession';
import { createMockChannelMessagesAdapter } from './mockChannelMessagesAdapter';
import type { ChannelMessagesListener } from './channelMessages';

const user = { displayName: 'Nacho', email: 'nacho@example.test' };
const context = { serverId: 'server-1', channelId: 'channel-1' };

function listener(): ChannelMessagesListener {
  return {
    onStatus: vi.fn(),
    onMessage: vi.fn(),
    onError: vi.fn(),
  };
}

beforeEach(() => setAuthenticatedUser(user));
afterEach(clearActiveSession);

describe('mock channel messages adapter', () => {
  it('connects two clients and broadcasts one persisted message', async () => {
    const adapter = createMockChannelMessagesAdapter();
    const firstListener = listener();
    const secondListener = listener();
    const first = await adapter.connect(context, firstListener);
    const second = await adapter.connect(context, secondListener);

    const persisted = await first.send({
      ...context,
      clientMessageId: 'client-1',
      content: 'Hola canal',
    });

    expect(persisted).toMatchObject({ sequence: 1, content: 'Hola canal' });
    expect(firstListener.onMessage).toHaveBeenCalledWith(persisted);
    expect(secondListener.onMessage).toHaveBeenCalledWith(persisted);
    first.close();
    second.close();
  });

  it('returns the original message for a repeated client id', async () => {
    const adapter = createMockChannelMessagesAdapter();
    const connection = await adapter.connect(context, listener());
    const command = {
      ...context,
      clientMessageId: '00000000-0000-4000-8000-000000000002',
      content: 'Una sola vez',
    };
    const first = await connection.send(command);
    const duplicate = await connection.send(command);
    expect(duplicate).toBe(first);
    connection.close();
  });

  it('rejects a reused client id with changed content', async () => {
    const adapter = createMockChannelMessagesAdapter();
    const connection = await adapter.connect(context, listener());
    const command = {
      ...context,
      clientMessageId: '00000000-0000-4000-8000-000000000003',
      content: 'Primera versión',
    };
    await connection.send(command);

    await expect(
      connection.send({ ...command, content: 'Contenido distinto' }),
    ).rejects.toMatchObject({ code: 'validation' });
    connection.close();
  });

  it('rejects reuse of an author client id in another channel', async () => {
    const adapter = createMockChannelMessagesAdapter();
    const firstListener = listener();
    const secondListener = listener();
    const first = await adapter.connect(context, firstListener);
    const secondContext = { ...context, channelId: 'channel-2' };
    const second = await adapter.connect(secondContext, secondListener);
    const clientMessageId = '00000000-0000-4000-8000-000000000004';

    const original = await first.send({
      ...context,
      clientMessageId,
      content: 'Mismo autor y destino inicial',
    });
    await expect(
      second.send({
        ...secondContext,
        clientMessageId,
        content: original.content!,
      }),
    ).rejects.toMatchObject({ code: 'validation' });

    const nextChannelMessage = await second.send({
      ...secondContext,
      clientMessageId: '00000000-0000-4000-8000-000000000005',
      content: 'Secuencia independiente',
    });
    expect(nextChannelMessage.sequence).toBe(1);
    expect(firstListener.onMessage).toHaveBeenCalledOnce();
    expect(secondListener.onMessage).toHaveBeenCalledOnce();
    first.close();
    second.close();
  });

  it('delivers a message only to subscribers of its channel', async () => {
    const adapter = createMockChannelMessagesAdapter();
    const firstListener = listener();
    const otherListener = listener();
    const first = await adapter.connect(context, firstListener);
    const other = await adapter.connect(
      { ...context, channelId: 'channel-2' },
      otherListener,
    );

    await first.send({
      ...context,
      clientMessageId: 'client-1',
      content: 'Solo canal uno',
    });

    expect(firstListener.onMessage).toHaveBeenCalledOnce();
    expect(otherListener.onMessage).not.toHaveBeenCalled();
    first.close();
    other.close();
  });

  it('paginates by exclusive sequence and replays after a disconnect', async () => {
    const adapter = createMockChannelMessagesAdapter();
    const writer = await adapter.connect(context, listener());
    for (let sequence = 1; sequence <= 5; sequence += 1) {
      await writer.send({
        ...context,
        clientMessageId: `client-${sequence}`,
        content: `Mensaje ${sequence}`,
      });
    }

    const recent = await adapter.loadHistory({ ...context, limit: 2 });
    expect(recent.messages.map(({ sequence }) => sequence)).toEqual([4, 5]);
    expect(recent.nextCursor).toBe(4);
    const previous = await adapter.loadHistory({
      ...context,
      before: recent.nextCursor,
      limit: 2,
    });
    expect(previous.messages.map(({ sequence }) => sequence)).toEqual([2, 3]);
    expect(previous.nextCursor).toBe(2);

    const reconnecting = listener();
    const reopened = await adapter.connect(
      { ...context, afterSequence: 3 },
      reconnecting,
    );
    expect(reconnecting.onMessage).toHaveBeenCalledTimes(2);
    expect(reconnecting.onMessage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ sequence: 4 }),
    );
    expect(reconnecting.onMessage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ sequence: 5 }),
    );
    reopened.close();
    writer.close();
  });

  it('rejects connection without an active session', async () => {
    clearActiveSession();
    await expect(
      createMockChannelMessagesAdapter().connect(context, listener()),
    ).rejects.toThrow('La sesión terminó');
  });
});
