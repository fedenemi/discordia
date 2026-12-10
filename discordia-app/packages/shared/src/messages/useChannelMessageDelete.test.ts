import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setAuthenticatedUser,
} from '../auth/activeSession';
import {
  ChannelMessagesError,
  type ChannelMessage,
  type ChannelMessagesAdapter,
  type ChannelMessagesListener,
  type ChannelHistoryRequest,
  type ChannelHistoryPage,
  type DeleteChannelMessage,
} from './channelMessages';
import { useChannelMessages } from './useChannelMessages';

afterEach(() => {
  cleanup();
  clearActiveSession();
});

const own: ChannelMessage = {
  id: 'own',
  serverId: 'server',
  channelId: 'channel',
  authorId: 'author',
  clientMessageId: 'client-own',
  sequence: 1,
  content: 'Own message',
  createdAt: '2026-10-07T00:00:00Z',
  own: true,
};
const foreign: ChannelMessage = {
  ...own,
  id: 'foreign',
  authorId: 'other-author',
  clientMessageId: 'client-foreign',
  sequence: 2,
  content: 'Foreign message',
  own: false,
};
const tombstone = (message: ChannelMessage): ChannelMessage => ({
  ...message,
  content: null,
  revision: 1,
  deletedAt: '2026-10-07T01:00:00Z',
});
function fixture(messages = [own, foreign]) {
  const listeners: ChannelMessagesListener[] = [];
  const remove = vi.fn(async (command: DeleteChannelMessage) =>
    tombstone(messages.find((message) => message.id === command.messageId)!),
  );
  const loadHistory = vi.fn(
    async (_request: ChannelHistoryRequest): Promise<ChannelHistoryPage> => ({
      messages,
    }),
  );
  const close = vi.fn();
  const send = vi.fn();
  const edit = vi.fn(async () => own);
  const adapter: ChannelMessagesAdapter = {
    loadHistory,
    async connect(_context, listener) {
      listeners.push(listener);
      listener.onStatus('connected');
      return { send, edit, delete: remove, close };
    },
  };
  return { adapter, listeners, remove, loadHistory, close, send, edit };
}
function show(test: ReturnType<typeof fixture>, canManageMessages = false) {
  const refreshNavigation = vi.fn();
  const view = renderHook(
    ({ channelId, moderator }) =>
      useChannelMessages('server', channelId, test.adapter, undefined, {
        canManageMessages: moderator,
        refreshNavigation,
      }),
    { initialProps: { channelId: 'channel', moderator: canManageMessages } },
  );
  return { ...view, refreshNavigation };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (value: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe('shared deletion policy and lifecycle', () => {
  it('opens a foreign message menu only for an explicit non-mutation contact action', async () => {
    const test = fixture();
    const { result } = show(test);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    act(() => result.current.openMessageActions(foreign));
    expect(result.current.actionMessageId).toBeUndefined();
    act(() => result.current.openMessageActions(foreign, true));
    expect(result.current.actionMessageId).toBe(foreign.id);
    expect(result.current.canConfirmDelete).toBe(false);
    expect(test.remove).not.toHaveBeenCalled();
  });

  it('requires the canonical author or current moderation capability', async () => {
    const test = fixture();
    const { result, rerender } = show(test);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    act(() => result.current.startDelete({ ...foreign, own: true }));
    expect(result.current.deleting).toBeUndefined();
    act(() => result.current.startDelete(own));
    expect(result.current.deleting?.messageId).toBe(own.id);
    act(() => result.current.cancelDelete());
    rerender({ channelId: 'channel', moderator: true });
    act(() => result.current.startDelete(foreign));
    await act(() => result.current.confirmDelete());
    expect(result.current.messages).toEqual([own]);
    expect(test.remove).toHaveBeenCalledWith({
      channelId: 'channel',
      messageId: 'foreign',
    });
  });
  it('cancels without a command and waits for confirmation while preserving the composer draft', async () => {
    const test = fixture();
    const pending = deferred<ChannelMessage>();
    test.remove.mockReturnValueOnce(pending.promise);
    const { result } = show(test);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    act(() => {
      result.current.setDraft('Preserved draft');
      result.current.startDelete(own);
    });
    act(() => result.current.cancelDelete());
    expect(test.remove).not.toHaveBeenCalled();
    act(() => result.current.startDelete(own));
    let deleting!: Promise<void>;
    act(() => {
      deleting = result.current.confirmDelete();
    });
    await act(() => result.current.confirmDelete());
    await act(() => result.current.send());
    expect(test.remove).toHaveBeenCalledOnce();
    expect(test.send).not.toHaveBeenCalled();
    expect(result.current.messages).toContainEqual(own);
    expect(result.current.deleting?.pending).toBe(true);
    act(() => result.current.cancelDelete());
    expect(result.current.deleting?.pending).toBe(true);
    await act(async () => {
      pending.resolve(tombstone(own));
      await deleting;
    });
    expect(result.current.messages).toEqual([foreign]);
    expect(result.current.draft).toBe('Preserved draft');
  });
  it('excludes an open editor and a deletion confirmation from other mutations', async () => {
    const test = fixture();
    const { result } = show(test, true);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    act(() => result.current.startEdit(own));
    act(() => result.current.startDelete(foreign));
    expect(result.current.deleting).toBeUndefined();
    act(() => result.current.cancelEdit());
    act(() => result.current.startDelete(foreign));
    act(() => result.current.startEdit(own));
    expect(result.current.editing).toBeUndefined();
    act(() => result.current.openMessageActions(own));
    expect(result.current.actionMessageId).toBeUndefined();
  });
  it('rechecks the capability when confirmation is submitted', async () => {
    const test = fixture();
    const { result, rerender } = show(test, true);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    act(() => result.current.startDelete(foreign));
    rerender({ channelId: 'channel', moderator: false });
    await act(() => result.current.confirmDelete());
    expect(test.remove).not.toHaveBeenCalled();
    expect(result.current.canConfirmDelete).toBe(false);
  });
  it('refreshes history/navigation for an ambiguous not_found without assuming deletion', async () => {
    const test = fixture();
    test.remove.mockRejectedValueOnce(
      new ChannelMessagesError('', 'not_found'),
    );
    const history = deferred<ChannelHistoryPage>();
    const { result, refreshNavigation } = show(test);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    test.loadHistory.mockReturnValueOnce(history.promise);
    act(() => result.current.startDelete(own));
    await act(() => result.current.confirmDelete());
    expect(result.current.messages).toContainEqual(own);
    expect(result.current.deleting?.error).toContain('No pudimos eliminar');
    expect(result.current.canConfirmDelete).toBe(false);
    expect(refreshNavigation).toHaveBeenCalledOnce();
    await act(async () => history.resolve({ messages: [own, foreign] }));
    expect(result.current.canConfirmDelete).toBe(true);
  });
  it('keeps a definite temporary failure available for explicit retry', async () => {
    const test = fixture();
    test.remove.mockRejectedValueOnce(
      new ChannelMessagesError('', 'unavailable'),
    );
    const { result } = show(test);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    act(() => result.current.startDelete(own));
    await act(() => result.current.confirmDelete());
    expect(result.current.deleting?.pending).toBe(false);
    expect(result.current.canConfirmDelete).toBe(true);
    expect(test.remove).toHaveBeenCalledOnce();
    await act(() => result.current.confirmDelete());
    expect(result.current.messages).toEqual([foreign]);
  });
  it('requires reconnection and a full fresh history before retrying an uncertain result', async () => {
    const test = fixture();
    test.remove.mockRejectedValueOnce(
      new ChannelMessagesError('', 'uncertain'),
    );
    const { result } = show(test);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    act(() => result.current.startDelete(own));
    await act(() => result.current.confirmDelete());
    expect(test.close).toHaveBeenCalledOnce();
    expect(result.current.deleting?.recovering).toBe(true);
    await act(() => result.current.confirmDelete());
    expect(test.remove).toHaveBeenCalledOnce();
    const history = deferred<ChannelHistoryPage>();
    test.loadHistory.mockReturnValueOnce(history.promise);
    act(() => result.current.retry());
    await waitFor(() => expect(test.listeners).toHaveLength(2));
    expect(result.current.canConfirmDelete).toBe(false);
    await act(async () => history.resolve({ messages: [own, foreign] }));
    expect(result.current.canConfirmDelete).toBe(true);
    expect(test.remove).toHaveBeenCalledOnce();
  });
  it('accepts a remote tombstone once and closes a selected editor or confirmation', async () => {
    const test = fixture();
    const { result } = show(test, true);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    act(() => result.current.startEdit(own));
    act(() => test.listeners[0].onMessage(tombstone(own)));
    expect(result.current.editing).toBeUndefined();
    expect(result.current.editFeedback).toContain('eliminado');
    act(() => result.current.startDelete(foreign));
    act(() => {
      test.listeners[0].onMessage(tombstone(foreign));
      test.listeners[0].onMessage(tombstone(foreign));
    });
    expect(result.current.deleting).toBeUndefined();
    expect(result.current.messages).toEqual([]);
    expect(result.current.contiguousSequence).toBe(2);
  });
  it.each(['conversation', 'session'])(
    'discards late outcomes after changing %s',
    async (scope) => {
      const test = fixture();
      const pending = deferred<ChannelMessage>();
      test.remove.mockReturnValueOnce(pending.promise);
      const { result, rerender } = show(test);
      await waitFor(() => expect(result.current.historyReady).toBe(true));
      act(() => result.current.startDelete(own));
      let deleting!: Promise<void>;
      act(() => {
        deleting = result.current.confirmDelete();
      });
      if (scope === 'session')
        act(() =>
          setAuthenticatedUser({
            email: 'another@example.test',
            displayName: 'Another',
          }),
        );
      else rerender({ channelId: 'another-channel', moderator: false });
      await act(async () => {
        pending.resolve(tombstone(own));
        await deleting;
      });
      expect(result.current.deleting).toBeUndefined();
      expect(result.current.messageFeedback).toBe('');
    },
  );
  it('rejects a response that is not a matching tombstone as uncertain', async () => {
    const test = fixture();
    test.remove.mockResolvedValueOnce(own);
    const { result } = show(test);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    act(() => result.current.startDelete(own));
    await act(() => result.current.confirmDelete());
    expect(result.current.messages).toContainEqual(own);
    expect(result.current.deleting?.recovering).toBe(true);
  });
});

describe('deletion recovery through active-only history', () => {
  it('retires a message before the reconnect cursor, keeps sequence, and rejects stale state', async () => {
    const test = fixture();
    const { result } = show(test);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    test.loadHistory.mockResolvedValueOnce({ messages: [foreign] });
    act(() => test.listeners[0].onStatus('closed'));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    expect(result.current.messages).toEqual([foreign]);
    expect(result.current.contiguousSequence).toBe(2);
    act(() => test.listeners[1].onMessage(own));
    expect(result.current.messages).toEqual([foreign]);
  });
  it('handles an empty history after every represented message was removed', async () => {
    const test = fixture();
    const { result } = show(test);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    test.loadHistory.mockResolvedValueOnce({ messages: [] });
    act(() => test.listeners[0].onStatus('closed'));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    expect(result.current.messages).toEqual([]);
    expect(result.current.contiguousSequence).toBe(2);
  });
  it('retains loaded older pages after a partial failure and retires only after full success', async () => {
    const recent = { ...foreign, sequence: 51 };
    const test = fixture([own, recent]);
    test.loadHistory.mockImplementation(async (request) =>
      request.before
        ? { messages: [own] }
        : { messages: [recent], nextCursor: 51 },
    );
    const { result } = show(test);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    await act(() => result.current.loadPrevious());
    test.loadHistory.mockImplementation(async (request) => {
      if (request.before) throw new Error('partial failure');
      return { messages: [recent], nextCursor: 51 };
    });
    act(() => test.listeners[0].onStatus('closed'));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.historyError).toBeTruthy());
    expect(result.current.messages).toContainEqual(own);
    test.loadHistory.mockImplementation(async (request) =>
      request.before
        ? { messages: [] }
        : { messages: [recent], nextCursor: 51 },
    );
    act(() => result.current.retryHistory());
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    expect(result.current.messages).toEqual([recent]);
  });
  it('does not retire a message first received while refresh was in progress', async () => {
    const test = fixture([own]);
    const { result } = show(test);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    const read = deferred<ChannelHistoryPage>();
    test.loadHistory.mockReturnValueOnce(read.promise);
    act(() => test.listeners[0].onStatus('closed'));
    act(() => result.current.retry());
    await waitFor(() => expect(test.loadHistory).toHaveBeenCalledTimes(2));
    act(() => test.listeners[1].onMessage(foreign));
    await act(async () => read.resolve({ messages: [] }));
    expect(result.current.messages).toEqual([foreign]);
  });
  it('ignores a late snapshot from a replaced connection after successful retirement', async () => {
    const test = fixture();
    const { result } = show(test);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    const stale = deferred<ChannelHistoryPage>();
    test.loadHistory.mockReturnValueOnce(stale.promise);
    act(() => test.listeners[0].onStatus('closed'));
    act(() => result.current.retry());
    await waitFor(() => expect(test.loadHistory).toHaveBeenCalledTimes(2));
    test.loadHistory.mockResolvedValueOnce({ messages: [foreign] });
    act(() => test.listeners[1].onStatus('closed'));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    expect(result.current.messages).toEqual([foreign]);
    await act(async () => stale.resolve({ messages: [own, foreign] }));
    expect(result.current.messages).toEqual([foreign]);
  });
});
