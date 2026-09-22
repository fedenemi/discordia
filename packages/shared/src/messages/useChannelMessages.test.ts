import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ChannelMessagesError,
  type ChannelMessage,
  type ChannelMessagesAdapter,
  type ChannelMessagesListener,
} from './channelMessages';
import { useChannelMessages } from './useChannelMessages';

afterEach(cleanup);

function message(): ChannelMessage {
  return {
    id: 'message-1',
    serverId: 'server-1',
    channelId: 'channel-1',
    authorId: 'author-1',
    clientMessageId: 'client-1',
    sequence: 1,
    content: 'Hola',
    createdAt: '2026-09-18T20:00:00.000Z',
    own: true,
  };
}

function adapter(send = vi.fn().mockResolvedValue(message())) {
  let listener: ChannelMessagesListener;
  const service: ChannelMessagesAdapter = {
    async connect(_context, nextListener) {
      listener = nextListener;
      nextListener.onStatus('connected');
      return { send, close: vi.fn() };
    },
  };
  return { service, send, emit: () => listener.onMessage(message()) };
}

describe('useChannelMessages', () => {
  it('validates, sends once and deduplicates acknowledgement plus broadcast', async () => {
    const fixture = adapter();
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', fixture.service),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));
    await act(() => result.current.send());
    expect(fixture.send).not.toHaveBeenCalled();
    expect(result.current.draftError).toBeTruthy();
    act(() => result.current.setDraft('Hola'));
    await act(() => result.current.send());
    expect(fixture.send).toHaveBeenCalledOnce();
    expect(result.current.messages).toHaveLength(1);
    act(fixture.emit);
    expect(result.current.messages).toHaveLength(1);
    expect(result.current.draft).toBe('');
  });

  it('retains the draft and exposes safe feedback after send failure', async () => {
    const fixture = adapter(
      vi
        .fn()
        .mockRejectedValue(
          new ChannelMessagesError(
            'No tenés permiso para escribir acá.',
            'forbidden',
          ),
        ),
    );
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', fixture.service),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));
    act(() => result.current.setDraft('No borrar'));
    await act(() => result.current.send());
    expect(result.current.error).toBe('No tenés permiso para escribir acá.');
    expect(result.current.draft).toBe('No borrar');
  });
});
