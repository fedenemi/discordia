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

function message(sequence = 1): ChannelMessage {
  return {
    id: `message-${sequence}`,
    serverId: 'server-1',
    channelId: 'channel-1',
    authorId: 'author-1',
    clientMessageId: `client-${sequence}`,
    sequence,
    content: `Mensaje ${sequence}`,
    createdAt: `2026-09-18T20:00:0${sequence}.000Z`,
    own: true,
  };
}

function adapter(
  send = vi.fn().mockResolvedValue(message()),
  loadHistory = vi.fn().mockResolvedValue({ messages: [] }),
) {
  let listener: ChannelMessagesListener;
  const service: ChannelMessagesAdapter = {
    async connect(_context, nextListener) {
      listener = nextListener;
      nextListener.onStatus('connected');
      return {
        loadHistory,
        send,
        close: vi.fn(),
      };
    },
  };
  return {
    service,
    send,
    loadHistory,
    emit: (incoming = message()) => listener.onMessage(incoming),
  };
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

  it('loads recent history and prepends older pages in chronological order', async () => {
    const loadHistory = vi
      .fn()
      .mockResolvedValueOnce({
        messages: [message(2), message(3)],
        nextCursor: '1',
      })
      .mockResolvedValueOnce({ messages: [message(1)] });
    const fixture = adapter(vi.fn().mockResolvedValue(message(4)), loadHistory);
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', fixture.service),
    );

    await waitFor(() => expect(result.current.loadingHistory).toBe(false));
    expect(result.current.messages.map(({ sequence }) => sequence)).toEqual([
      2, 3,
    ]);
    expect(result.current.hasPrevious).toBe(true);
    await act(() => result.current.loadPrevious());
    expect(result.current.messages.map(({ sequence }) => sequence)).toEqual([
      1, 2, 3,
    ]);
    expect(result.current.hasPrevious).toBe(false);
  });

  it('requests and reports messages missed since the last known sequence', async () => {
    const contexts: Array<{ afterSequence?: number }> = [];
    let connections = 0;
    const service: ChannelMessagesAdapter = {
      async connect(context, listener) {
        contexts.push(context);
        connections += 1;
        listener.onStatus('connected');
        if (connections === 2) listener.onMessage(message(2));
        return {
          loadHistory: vi.fn().mockResolvedValue({
            messages: connections === 1 ? [message(1)] : [],
          }),
          send: vi.fn().mockResolvedValue(message(3)),
          close: vi.fn(),
        };
      },
    };
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', service),
    );
    await waitFor(() => expect(result.current.messages).toHaveLength(1));

    act(() => result.current.retry());
    await waitFor(() => expect(result.current.messages).toHaveLength(2));
    expect(contexts).toEqual([
      expect.objectContaining({ afterSequence: undefined }),
      expect.objectContaining({ afterSequence: 1 }),
    ]);
    await waitFor(() => expect(result.current.recoveredMessages).toBe(1));
  });

  it('replays from the last contiguous sequence when a live message leaves a gap', async () => {
    const contexts: Array<{ afterSequence?: number }> = [];
    let connections = 0;
    let firstListener: ChannelMessagesListener;
    const service: ChannelMessagesAdapter = {
      async connect(context, listener) {
        contexts.push(context);
        connections += 1;
        if (connections === 1) firstListener = listener;
        if (connections === 2) {
          listener.onMessage(message(12));
          listener.onMessage(message(13));
        }
        listener.onStatus('connected');
        return {
          loadHistory: vi
            .fn()
            .mockImplementation(async (request) =>
              request?.cursor
                ? { messages: [message(9)] }
                : { messages: [message(10), message(11)], nextCursor: '9' },
            ),
          send: vi.fn().mockResolvedValue(message(14)),
          close: vi.fn(),
        };
      },
    };
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', service),
    );
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(() => result.current.loadPrevious());

    act(() => firstListener.onMessage(message(13)));
    expect(result.current.messages.map(({ sequence }) => sequence)).toEqual([
      9, 10, 11, 13,
    ]);
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.messages).toHaveLength(5));
    expect(contexts[1]).toEqual(expect.objectContaining({ afterSequence: 11 }));
    expect(result.current.messages.map(({ sequence }) => sequence)).toEqual([
      9, 10, 11, 12, 13,
    ]);
    expect(result.current.recoveredMessages).toBe(1);

    act(() => result.current.retry());
    await waitFor(() => expect(contexts).toHaveLength(3));
    expect(contexts[2]).toEqual(expect.objectContaining({ afterSequence: 13 }));
  });
});
