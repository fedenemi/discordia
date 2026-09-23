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
      clientMessageId: 'stable-client-id',
      content: 'Una sola vez',
    };
    const first = await connection.send(command);
    const duplicate = await connection.send(command);
    expect(duplicate).toBe(first);
    connection.close();
  });

  it('paginates older messages and replays messages missed after disconnecting', async () => {
    const adapter = createMockChannelMessagesAdapter();
    const firstListener = listener();
    const writer = await adapter.connect(context, firstListener);
    for (let sequence = 1; sequence <= 6; sequence += 1) {
      await writer.send({
        ...context,
        clientMessageId: `client-${sequence}`,
        content: `Mensaje ${sequence}`,
      });
    }

    const recent = await writer.loadHistory({ limit: 2 });
    expect(recent.messages.map(({ sequence }) => sequence)).toEqual([5, 6]);
    expect(recent.nextCursor).toBe('4');
    const previous = await writer.loadHistory({
      cursor: recent.nextCursor,
      limit: 2,
    });
    expect(previous.messages.map(({ sequence }) => sequence)).toEqual([3, 4]);

    const reconnectingListener = listener();
    const reconnecting = await adapter.connect(
      { ...context, afterSequence: 4 },
      reconnectingListener,
    );
    expect(reconnectingListener.onMessage).toHaveBeenCalledTimes(2);
    expect(reconnectingListener.onMessage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ sequence: 5 }),
    );
    expect(reconnectingListener.onMessage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ sequence: 6 }),
    );
    reconnecting.close();
    writer.close();
  });

  it('rejects connection without an active session', async () => {
    clearActiveSession();
    await expect(
      createMockChannelMessagesAdapter().connect(context, listener()),
    ).rejects.toThrow('La sesión terminó');
  });
});
