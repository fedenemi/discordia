import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ChannelMessagesError,
  type ChannelMessage,
  type ChannelMessagesListener,
  type ChannelMessagesAdapter,
  type EditChannelMessage,
  type ChannelHistoryRequest,
} from './channelMessages';
import { useChannelMessages } from './useChannelMessages';
import { attachment } from './attachments.test-support';

afterEach(cleanup);
const original: ChannelMessage = {
  id: 'message-1',
  serverId: 'server-1',
  channelId: 'channel-1',
  authorId: 'author-1',
  clientMessageId: 'client-1',
  sequence: 1,
  content: 'Original',
  createdAt: '2026-09-25T00:00:00Z',
  own: true,
};
const corrected = (content = 'Corrected', revision = 1) => ({
  ...original,
  content,
  revision,
  editedAt: '2026-09-25T01:00:00Z',
});
function fixture(
  edit = vi.fn(async (command: EditChannelMessage): Promise<ChannelMessage> =>
    corrected(command.content),
  ),
) {
  const listeners: ChannelMessagesListener[] = [];
  const loadHistory = vi.fn(async (_request: ChannelHistoryRequest) => ({
    messages: [original],
  }));
  const service: ChannelMessagesAdapter = {
    loadHistory,
    async connect(_context, listener) {
      listeners.push(listener);
      listener.onStatus('connected');
      return { send: vi.fn(), edit, close: vi.fn() };
    },
  };
  return { service, listeners, edit, loadHistory };
}
function show(service: ChannelMessagesAdapter) {
  return renderHook(
    ({ channelId }) => useChannelMessages('server-1', channelId, service),
    { initialProps: { channelId: 'channel-1' } },
  );
}

describe('shared message editor', () => {
  it('allows removing a caption when the stored message retains files', async () => {
    const test = fixture();
    const withFiles = { ...original, attachments: [attachment] };
    test.loadHistory.mockResolvedValueOnce({ messages: [withFiles] });
    test.edit.mockResolvedValueOnce({
      ...corrected(''),
      attachments: [attachment],
    });
    const { result } = show(test.service);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    act(() => result.current.startEdit(withFiles));
    act(() => result.current.setEditDraft(''));
    await act(() => result.current.saveEdit());
    expect(result.current.messages[0].content).toBe('');
    expect(result.current.messages[0].attachments).toEqual([attachment]);
  });
  it('confirms an edit without losing a new-message draft and supports cancellation', async () => {
    const test = fixture();
    const { result } = show(test.service);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    act(() => {
      result.current.setDraft('New message draft');
      result.current.startEdit(original);
    });
    act(() => result.current.setEditDraft('Corrected'));
    await act(() => result.current.saveEdit());
    expect(result.current.messages[0]).toMatchObject({
      revision: 1,
      content: 'Corrected',
      sequence: 1,
    });
    expect(result.current.editing).toBeUndefined();
    expect(result.current.draft).toBe('New message draft');
    act(() => result.current.startEdit(result.current.messages[0]));
    act(() => result.current.setEditDraft('Discard this'));
    act(() => result.current.cancelEdit());
    expect(result.current.messages[0].content).toBe('Corrected');
    expect(test.edit).toHaveBeenCalledOnce();
  });
  it('rejects foreign and invalid edits and preserves a draft after service rejection', async () => {
    const test = fixture();
    const { result } = show(test.service);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    act(() => result.current.startEdit({ ...original, own: false }));
    expect(result.current.editing).toBeUndefined();
    act(() => result.current.startEdit(original));
    for (const content of [' ', '\0', 'a'.repeat(2001)]) {
      act(() => result.current.setEditDraft(content));
      await act(() => result.current.saveEdit());
      expect(result.current.editing?.error).toBeTruthy();
    }
    expect(test.edit).not.toHaveBeenCalled();
    test.edit.mockRejectedValueOnce(new ChannelMessagesError('', 'not_found'));
    act(() => result.current.setEditDraft('Keep this'));
    await act(() => result.current.saveEdit());
    expect(result.current.editing).toMatchObject({
      draft: 'Keep this',
      saving: false,
      uncertain: false,
    });
    expect(result.current.status).toBe('connected');
  });
  it('blocks duplicates and ignores a result returned after navigation', async () => {
    let complete!: (message: ChannelMessage) => void;
    const pending = new Promise<ChannelMessage>((resolve) => {
      complete = resolve;
    });
    const edit = vi.fn((_command: EditChannelMessage) => pending);
    const test = fixture(edit);
    const { result, rerender } = show(test.service);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    act(() => result.current.startEdit(original));
    let saving!: Promise<void>;
    act(() => {
      saving = result.current.saveEdit();
      void result.current.saveEdit();
      result.current.cancelEdit();
    });
    expect(edit).toHaveBeenCalledOnce();
    expect(result.current.editing?.saving).toBe(true);
    rerender({ channelId: 'channel-2' });
    await act(async () => {
      complete(corrected());
      await saving;
    });
    expect(result.current.editing).toBeUndefined();
    expect(result.current.messages).toEqual([]);
  });
  it('requires a fresh history read before retrying an uncertain edit', async () => {
    const test = fixture();
    test.edit.mockRejectedValueOnce(new ChannelMessagesError('', 'uncertain'));
    const { result } = show(test.service);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    act(() => result.current.startEdit(original));
    act(() => result.current.setEditDraft('Corrected'));
    await act(() => result.current.saveEdit());
    expect(result.current.editing).toMatchObject({
      draft: 'Corrected',
      uncertain: true,
    });
    await act(() => result.current.saveEdit());
    expect(test.edit).toHaveBeenCalledOnce();
    let finishRead!: (page: { messages: ChannelMessage[] }) => void;
    test.loadHistory.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRead = resolve;
        }),
    );
    act(() => result.current.retry());
    await waitFor(() => expect(test.loadHistory).toHaveBeenCalledTimes(2));
    expect(result.current.canSaveEdit).toBe(false);
    await act(async () => {
      finishRead({ messages: [corrected()] });
    });
    await waitFor(() => expect(result.current.editing?.uncertain).toBe(false));
    expect(result.current.messages[0].content).toBe('Corrected');
    expect(test.edit).toHaveBeenCalledOnce();
  });
  it('cannot bypass recovery by cancelling and reopening an uncertain editor', async () => {
    const test = fixture();
    test.edit.mockRejectedValueOnce(new ChannelMessagesError('', 'uncertain'));
    const { result } = show(test.service);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    act(() => result.current.startEdit(original));
    await act(() => result.current.saveEdit());
    let finishRead!: (page: { messages: ChannelMessage[] }) => void;
    test.loadHistory.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRead = resolve;
        }),
    );
    act(() => result.current.retry());
    await waitFor(() => expect(test.loadHistory).toHaveBeenCalledTimes(2));
    act(() => result.current.cancelEdit());
    act(() => result.current.startEdit(original));
    await act(() => result.current.saveEdit());
    expect(result.current.editing).toBeUndefined();
    expect(result.current.canEdit).toBe(false);
    expect(test.edit).toHaveBeenCalledOnce();
    await act(async () => finishRead({ messages: [corrected()] }));
    act(() => result.current.startEdit(result.current.messages[0]));
    expect(result.current.editing?.draft).toBe('Corrected');
    expect(result.current.canSaveEdit).toBe(true);
  });
});

describe('mutation history recovery', () => {
  it('refreshes every represented page and retains a newer live revision', async () => {
    const test = fixture();
    const old = {
      ...original,
      id: 'old',
      clientMessageId: 'old-client',
      sequence: 1,
    };
    const recent = {
      ...original,
      id: 'recent',
      clientMessageId: 'recent-client',
      sequence: 51,
    };
    test.loadHistory.mockImplementation(async (request) =>
      request.before
        ? { messages: [old] }
        : { messages: [recent], nextCursor: 51 },
    );
    const { result } = show(test.service);
    await waitFor(() => expect(result.current.hasPrevious).toBe(true));
    await act(() => result.current.loadPrevious());
    const liveOld = {
      ...old,
      revision: 3,
      editedAt: corrected().editedAt,
      content: 'Newest live',
    };
    test.loadHistory.mockImplementation(async (request) =>
      request.before
        ? {
            messages: [
              {
                ...old,
                revision: 2,
                editedAt: corrected().editedAt,
                content: 'HTTP edit',
              },
            ],
          }
        : { messages: [recent], nextCursor: 51 },
    );
    act(() => test.listeners[0].onStatus('closed'));
    act(() => result.current.retry());
    await waitFor(() => expect(test.listeners).toHaveLength(2));
    act(() => test.listeners[1].onMessage(liveOld));
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    expect(test.loadHistory).toHaveBeenCalledTimes(4);
    expect(result.current.messages.map((message) => message.content)).toEqual([
      'Newest live',
      'Original',
    ]);
  });
  it('hides tombstones and keeps their creation sequence in the replay cursor', async () => {
    const test = fixture();
    const { result } = show(test.service);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    act(() =>
      test.listeners[0].onMessage({
        ...original,
        content: null,
        revision: 1,
        deletedAt: corrected().editedAt,
      }),
    );
    expect(result.current.messages).toEqual([]);
    expect(result.current.contiguousSequence).toBe(1);
    act(() => test.listeners[0].onMessage(original));
    expect(result.current.messages).toEqual([]);
  });
});

it.each(['forbidden_word', 'message_filter_unavailable'] as const)(
  'retains separate edit and composer drafts on %s and permits correction',
  async (code) => {
    const h = fixture();
    h.edit.mockRejectedValueOnce(
      new ChannelMessagesError('private detail', code),
    );
    const { result } = show(h.service);
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    act(() => {
      result.current.setDraft('Composer draft');
      result.current.startEdit(original);
    });
    act(() => result.current.setEditDraft('Rejected edit'));
    await act(() => result.current.saveEdit());
    expect(result.current.editing).toMatchObject({
      draft: 'Rejected edit',
      uncertain: false,
      saving: false,
    });
    expect(result.current.editing?.error).not.toContain('private detail');
    expect(result.current.messages[0].content).toBe('Original');
    expect(result.current.draft).toBe('Composer draft');
    expect(result.current.status).toBe('connected');
    act(() => result.current.setEditDraft('Corrected edit'));
    await act(() => result.current.saveEdit());
    expect(result.current.messages[0].content).toBe('Corrected edit');
    expect(result.current.editing).toBeUndefined();
    expect(result.current.draft).toBe('Composer draft');
  },
);
