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

  it('rejects connection without an active session', async () => {
    clearActiveSession();
    await expect(
      createMockChannelMessagesAdapter().connect(context, listener()),
    ).rejects.toThrow('La sesión terminó');
  });
});
