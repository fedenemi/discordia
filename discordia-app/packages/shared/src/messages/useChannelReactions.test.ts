import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setAuthenticatedUser,
} from '../auth/activeSession';
import {
  ChannelMessagesError,
  type ChannelHistoryRequest,
  type ChannelHistoryPage,
  type ChannelMessage,
  type ChannelMessagesAdapter,
  type ChannelMessagesListener,
} from './channelMessages';
import type {
  ChannelReactionUpdate,
  SetChannelReaction,
} from './channelReactions';
import { useChannelMessages as useReconnectingChannelMessages } from './useChannelMessages';

/**
 * These tests pin what a single connection does when it ends. Automatic
 * reconnection would replace that connection underneath them, so it is turned
 * off here and covered by useChannelReconnect.test.tsx.
 */
const useChannelMessages: typeof useReconnectingChannelMessages = (
  serverId,
  channelId,
  adapter,
  generateClientMessageId,
  options,
) =>
  useReconnectingChannelMessages(
    serverId,
    channelId,
    adapter,
    generateClientMessageId,
    { reconnectDelaysMs: [], ...options },
  );

const emoji = { kind: 'unicode', value: '👍' } as const;
const unusual = { kind: 'unicode', value: '👩🏽‍🚀' } as const;
const message: ChannelMessage = {
  id: 'message',
  serverId: 'server',
  channelId: 'channel',
  authorId: 'author',
  clientMessageId: 'client',
  sequence: 1,
  content: 'Hello',
  createdAt: '2026-11-02T00:00:00Z',
  own: true,
  reactions: [],
  reactionsRevision: 0,
};
const event: ChannelReactionUpdate = {
  serverId: 'server',
  channelId: 'channel',
  messageId: message.id,
  sequence: 1,
  emoji,
  count: 1,
  userId: 'me',
  reactedByUser: true,
  own: true,
  reactionsRevision: 1,
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (failure: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function fixture(initial: readonly ChannelMessage[] = [message]) {
  let rows = initial;
  const listeners: ChannelMessagesListener[] = [];
  const contexts: { afterSequence?: number }[] = [];
  const setReaction = vi.fn(
    async (command: SetChannelReaction): Promise<ChannelReactionUpdate> => ({
      ...event,
      messageId: command.messageId,
      emoji: command.emoji,
      reactedByUser: command.reacted,
      count: command.reacted ? 1 : 0,
    }),
  );
  const loadHistory = vi.fn(
    async (_request: ChannelHistoryRequest): Promise<ChannelHistoryPage> => ({
      messages: rows,
    }),
  );
  const send = vi.fn(async () => message);
  const close = vi.fn();
  const adapter: ChannelMessagesAdapter = {
    loadHistory,
    async connect(context, listener) {
      listeners.push(listener);
      contexts.push(context);
      listener.onStatus('connected');
      return { setReaction, send, edit: vi.fn(), delete: vi.fn(), close };
    },
  };
  return {
    adapter,
    listeners,
    contexts,
    setReaction,
    loadHistory,
    send,
    close,
    setRows: (value: readonly ChannelMessage[]) => {
      rows = value;
    },
  };
}
function show(test: ReturnType<typeof fixture>) {
  return renderHook(
    ({ channelId }) =>
      useChannelMessages(
        'server',
        channelId,
        test.adapter,
        () => '11111111-1111-4111-8111-111111111111',
      ),
    { initialProps: { channelId: 'channel' } },
  );
}
afterEach(() => {
  cleanup();
  clearActiveSession();
});

describe('shared reaction operation lifecycle', () => {
  it('confirms counts, preserves the draft, excludes other commands and toggles only own presence', async () => {
    const test = fixture();
    const { result } = show(test);
    await waitFor(() => expect(result.current.canReact).toBe(true));
    act(() => result.current.setDraft('Unsent draft'));
    const pending = deferred<ChannelReactionUpdate>();
    test.setReaction.mockReturnValueOnce(pending.promise);
    let saving!: Promise<void>;
    act(() => {
      saving = result.current.reactToMessage(message.id, emoji);
      void result.current.reactToMessage(message.id, emoji);
    });
    expect(test.setReaction).toHaveBeenCalledTimes(1);
    expect(result.current.messages[0].reactions).toEqual([]);
    act(() => {
      result.current.startEdit(message);
      result.current.startDelete(message);
    });
    await act(() => result.current.send());
    expect(result.current.editing).toBeUndefined();
    expect(result.current.deleting).toBeUndefined();
    expect(test.send).not.toHaveBeenCalled();
    await act(async () => {
      pending.resolve(event);
      await saving;
    });
    expect(result.current.messages[0].reactions).toEqual([
      { emoji, count: 1, reactedByMe: true },
    ]);
    expect(result.current.draft).toBe('Unsent draft');
    test.setReaction.mockResolvedValueOnce({
      ...event,
      reactedByUser: false,
      count: 0,
      reactionsRevision: 2,
    });
    await act(() => result.current.reactToMessage(message.id, emoji));
    expect(test.setReaction.mock.calls.at(-1)?.[0].reacted).toBe(false);
    expect(result.current.messages[0].reactions).toEqual([]);
  });
  it('allows existing emojis outside the palette and ignores arbitrary new choices', async () => {
    const test = fixture([
      {
        ...message,
        reactionsRevision: 2,
        reactions: [{ emoji: unusual, count: 2, reactedByMe: false }],
      },
    ]);
    const { result } = show(test);
    await waitFor(() => expect(result.current.canReact).toBe(true));
    await act(() =>
      result.current.reactToMessage(message.id, {
        kind: 'unicode',
        value: '🦀',
      }),
    );
    expect(test.setReaction).not.toHaveBeenCalled();
    await act(() => result.current.reactToMessage(message.id, unusual));
    expect(test.setReaction).toHaveBeenCalledWith(
      expect.objectContaining({ emoji: unusual, reacted: true }),
    );
  });
  it.each(['forbidden', 'validation', 'unavailable'] as const)(
    'keeps %s safe, local and nonoptimistic',
    async (code) => {
      const test = fixture();
      const { result } = show(test);
      await waitFor(() => expect(result.current.canReact).toBe(true));
      test.setReaction.mockRejectedValueOnce(
        new ChannelMessagesError('sensitive upstream text', code),
      );
      await act(() => result.current.reactToMessage(message.id, emoji));
      expect(result.current.reactionOperation?.error).not.toContain(
        'sensitive',
      );
      expect(result.current.reactionOperation?.error).toBeTruthy();
      expect(result.current.forbidden).toBe(false);
      expect(result.current.status).toBe('connected');
      expect(result.current.messages[0].reactions).toEqual([]);
      expect(result.current.canReact).toBe(true);
    },
  );
  it('recovers before retry, keeps the same desired state and never automatically replays', async () => {
    const test = fixture();
    const { result } = show(test);
    await waitFor(() => expect(result.current.canReact).toBe(true));
    test.setReaction.mockRejectedValueOnce(
      new ChannelMessagesError('', 'uncertain'),
    );
    await act(() => result.current.reactToMessage(message.id, emoji));
    expect(result.current.reactionOperation).toMatchObject({
      uncertain: true,
      recovering: true,
      reacted: true,
    });
    await act(() => result.current.retryReaction());
    expect(test.setReaction).toHaveBeenCalledTimes(1);
    const read = deferred<ChannelHistoryPage>();
    test.loadHistory.mockReturnValueOnce(read.promise);
    act(() => result.current.retry());
    await waitFor(() => expect(test.loadHistory).toHaveBeenCalledTimes(2));
    await act(() => result.current.retryReaction());
    expect(test.setReaction).toHaveBeenCalledTimes(1);
    await act(async () => {
      read.resolve({ messages: [message] });
    });
    await waitFor(() =>
      expect(result.current.reactionOperation?.recovering).toBe(false),
    );
    await act(() => result.current.reactToMessage(message.id, emoji));
    expect(test.setReaction).toHaveBeenCalledTimes(1);
    await act(() => result.current.retryReaction());
    expect(test.setReaction).toHaveBeenCalledTimes(2);
    expect(
      test.setReaction.mock.calls.map(([command]) => command.reacted),
    ).toEqual([true, true]);
    expect(result.current.reactionOperation).toBeUndefined();
  });
  it('resolves an uncertain committed state from recovered personalized history', async () => {
    const test = fixture();
    const { result } = show(test);
    await waitFor(() => expect(result.current.canReact).toBe(true));
    test.setReaction.mockRejectedValueOnce(
      new ChannelMessagesError('', 'connection'),
    );
    await act(() => result.current.reactToMessage(message.id, emoji));
    test.setRows([
      {
        ...message,
        reactionsRevision: 1,
        reactions: [{ emoji, count: 1, reactedByMe: true }],
      },
    ]);
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    expect(result.current.reactionOperation).toBeUndefined();
    expect(test.setReaction).toHaveBeenCalledTimes(1);
  });
  it('retains uncertain intent when history recovery fails', async () => {
    const test = fixture();
    const { result } = show(test);
    await waitFor(() => expect(result.current.canReact).toBe(true));
    test.setReaction.mockRejectedValueOnce(
      new ChannelMessagesError('', 'connection'),
    );
    await act(() => result.current.reactToMessage(message.id, emoji));
    test.loadHistory.mockRejectedValueOnce(new Error('offline'));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.historyError).toBeTruthy());
    await act(() => result.current.retryReaction());
    expect(test.setReaction).toHaveBeenCalledTimes(1);
    expect(result.current.canReact).toBe(false);
  });
  it.each(['channel', 'session', 'unmount', 'delete', 'disconnect'])(
    'discards late outcomes after %s',
    async (reason) => {
      setAuthenticatedUser({
        displayName: 'First',
        email: 'first@test.invalid',
      });
      const test = fixture();
      const { result, rerender, unmount } = show(test);
      await waitFor(() => expect(result.current.canReact).toBe(true));
      const pending = deferred<ChannelReactionUpdate>();
      test.setReaction.mockReturnValueOnce(pending.promise);
      let saving!: Promise<void>;
      act(() => {
        saving = result.current.reactToMessage(message.id, emoji);
      });
      act(() => {
        if (reason === 'channel') rerender({ channelId: 'different' });
        if (reason === 'session')
          setAuthenticatedUser({
            displayName: 'Second',
            email: 'second@test.invalid',
          });
        if (reason === 'unmount') unmount();
        if (reason === 'delete')
          test.listeners[0].onMessage({
            ...message,
            revision: 1,
            content: null,
            deletedAt: '2026-11-02T01:00:00Z',
          });
        if (reason === 'disconnect') test.listeners[0].onStatus('closed');
      });
      await act(async () => {
        pending.resolve(event);
        await saving;
      });
      if (reason !== 'unmount')
        expect(
          result.current.messages.every((row) => !row.reactions?.length),
        ).toBe(true);
      if (reason === 'disconnect')
        expect(result.current.reactionOperation?.uncertain).toBe(true);
    },
  );
});

describe('reaction history and live integration', () => {
  it('preserves confirmed state after an ACK followed by unavailable live delivery', async () => {
    const test = fixture();
    const { result } = show(test);
    await waitFor(() => expect(result.current.canReact).toBe(true));
    test.setReaction.mockImplementationOnce(async () => {
      test.listeners[0].onReaction?.(event);
      test.listeners[0].onError(
        new ChannelMessagesError('', 'delivery_failed'),
      );
      return event;
    });
    await act(() => result.current.reactToMessage(message.id, emoji));
    expect(result.current.messages[0].reactions).toEqual([
      { emoji, count: 1, reactedByMe: true },
    ]);
    expect(test.setReaction).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('error');
  });

  it('drops reactions after history retires a missing retained message', async () => {
    const test = fixture([
      {
        ...message,
        reactionsRevision: 1,
        reactions: [{ emoji, count: 1, reactedByMe: true }],
      },
    ]);
    const { result } = show(test);
    await waitFor(() => expect(result.current.canReact).toBe(true));
    test.setRows([]);
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.messages).toEqual([]));
    act(() => {
      test.listeners.at(-1)?.onReaction?.({ ...event, reactionsRevision: 99 });
      test.listeners.at(-1)?.onMessage(message);
    });
    expect(result.current.messages).toEqual([]);
  });

  it('keeps reaction intent outside active editors and deletion confirmations', async () => {
    const test = fixture();
    const { result } = show(test);
    await waitFor(() => expect(result.current.canReact).toBe(true));
    act(() => result.current.startEdit(message));
    await act(() => result.current.reactToMessage(message.id, emoji));
    expect(test.setReaction).not.toHaveBeenCalled();
    act(() => result.current.cancelEdit());
    act(() => result.current.startDelete(message));
    await act(() => result.current.reactToMessage(message.id, emoji));
    expect(test.setReaction).not.toHaveBeenCalled();
  });

  it('buffers events before history, preserves newer clocks and never advances creation/read progress', async () => {
    const test = fixture();
    const read = deferred<ChannelHistoryPage>();
    test.loadHistory.mockReturnValueOnce(read.promise);
    const { result } = show(test);
    await waitFor(() => expect(test.listeners).toHaveLength(1));
    act(() => {
      test.listeners[0].onReaction?.({
        ...event,
        own: false,
        userId: 'other',
        count: 2,
        reactionsRevision: 2,
      });
      test.listeners[0].onReaction?.(event);
    });
    await act(async () => read.resolve({ messages: [message] }));
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    expect(result.current.messages[0].reactions).toEqual([
      { emoji, count: 2, reactedByMe: true },
    ]);
    expect(result.current.contiguousSequence).toBe(1);
    act(() => {
      test.listeners[0].onReaction?.({
        ...event,
        count: 0,
        reactedByUser: false,
        reactionsRevision: 3,
      });
      test.listeners[0].onReaction?.(event);
      test.listeners[0].onMessage({
        ...message,
        reactions: undefined,
        reactionsRevision: undefined,
        revision: 1,
        editedAt: '2026-11-02T01:00:00Z',
      });
    });
    expect(result.current.messages[0].reactions).toEqual([]);
    expect(result.current.contiguousSequence).toBe(1);
  });
  it('refreshes all retained pages after admission and blocks deleted messages from late events', async () => {
    const recent = {
      ...message,
      id: 'recent',
      clientMessageId: 'recent-client',
      sequence: 100,
    };
    const test = fixture();
    test.loadHistory.mockResolvedValueOnce({
      messages: [recent],
      nextCursor: 100,
    });
    test.loadHistory.mockResolvedValueOnce({ messages: [message] });
    const { result } = show(test);
    await waitFor(() => expect(result.current.hasPrevious).toBe(true));
    await act(() => result.current.loadPrevious());
    expect(result.current.messages).toHaveLength(2);
    test.loadHistory.mockResolvedValueOnce({
      messages: [recent],
      nextCursor: 100,
    });
    test.loadHistory.mockResolvedValueOnce({
      messages: [
        {
          ...message,
          reactionsRevision: 5,
          reactions: [{ emoji, count: 4, reactedByMe: true }],
        },
      ],
    });
    act(() => result.current.retry());
    await waitFor(() => expect(test.loadHistory).toHaveBeenCalledTimes(4));
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    expect(test.loadHistory.mock.calls[3][0].before).toBe(100);
    expect(result.current.messages[0].reactions?.[0].count).toBe(4);
    const active = test.listeners.at(-1)!;
    act(() =>
      active.onMessage({
        ...message,
        content: null,
        deletedAt: '2026-11-02T01:00:00Z',
        revision: 1,
      }),
    );
    act(() => active.onReaction?.({ ...event, reactionsRevision: 99 }));
    expect(result.current.messages.map((row) => row.id)).toEqual(['recent']);
    test.loadHistory.mockResolvedValueOnce({ messages: [recent] });
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    expect(result.current.messages.map((row) => row.id)).toEqual(['recent']);
  });
  it('applies reaction snapshots with unchanged content and preserves summaries across creation duplicates', async () => {
    const test = fixture([
      {
        ...message,
        reactionsRevision: 1,
        reactions: [{ emoji, count: 1, reactedByMe: true }],
      },
    ]);
    const { result } = show(test);
    await waitFor(() => expect(result.current.canReact).toBe(true));
    act(() =>
      test.listeners[0].onMessage({
        ...message,
        reactions: undefined,
        reactionsRevision: undefined,
      }),
    );
    expect(result.current.messages[0].reactions?.[0].count).toBe(1);
    test.setRows([{ ...message, reactionsRevision: 2, reactions: [] }]);
    act(() => result.current.retry());
    await waitFor(() =>
      expect(result.current.messages[0].reactions).toEqual([]),
    );
    act(() => test.listeners.at(-1)?.onReaction?.(event));
    expect(result.current.messages[0].reactions).toEqual([]);
  });
});

describe('custom emoji reactions', () => {
  const party = {
    kind: 'custom',
    id: '71111111-1111-4111-8111-111111111111',
    name: 'party_cat',
  } as const;

  it('adds a catalog custom emoji by id', async () => {
    const test = fixture();
    const { result } = show(test);
    await waitFor(() => expect(result.current.canReact).toBe(true));
    await act(() => result.current.reactToMessage(message.id, party));
    expect(test.setReaction.mock.calls[0][0]).toMatchObject({
      emoji: party,
      reacted: true,
    });
    expect(result.current.messages[0].reactions).toEqual([
      { emoji: party, count: 1, reactedByMe: true },
    ]);
  });

  it('settles a custom removal answered with not_found silently and re-reads history', async () => {
    const test = fixture([
      {
        ...message,
        reactionsRevision: 1,
        reactions: [{ emoji: party, count: 1, reactedByMe: true }],
      },
    ]);
    const { result } = show(test);
    await waitFor(() => expect(result.current.canReact).toBe(true));
    const reads = test.loadHistory.mock.calls.length;
    test.setRows([{ ...message, reactionsRevision: 2, reactions: [] }]);
    test.setReaction.mockRejectedValueOnce(
      new ChannelMessagesError('', 'not_found'),
    );
    await act(() => result.current.reactToMessage(message.id, party));
    expect(test.setReaction.mock.calls[0][0].reacted).toBe(false);
    expect(result.current.reactionOperation).toBeUndefined();
    await waitFor(() =>
      expect(test.loadHistory.mock.calls.length).toBeGreaterThan(reads),
    );
    await waitFor(() =>
      expect(result.current.messages[0].reactions).toEqual([]),
    );
    expect(result.current.canReact).toBe(true);
  });

  it('keeps the error for a unicode not_found', async () => {
    const test = fixture();
    const { result } = show(test);
    await waitFor(() => expect(result.current.canReact).toBe(true));
    test.setReaction.mockRejectedValueOnce(
      new ChannelMessagesError('', 'not_found'),
    );
    await act(() => result.current.reactToMessage(message.id, emoji));
    expect(result.current.reactionOperation?.error).toBeTruthy();
  });
});
