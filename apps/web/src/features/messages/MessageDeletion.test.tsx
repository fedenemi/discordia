import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ChannelMessagesError,
  type ChannelMessage,
  type ChannelMessagesWithHistoryAdapter,
  type ChannelMessagesListener,
  type DeleteChannelMessage,
} from '@discordia/shared';
import { ChannelConversation } from './ChannelConversation';

afterEach(cleanup);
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
  authorId: 'another',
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
function fixture() {
  let listener!: ChannelMessagesListener;
  const remove = vi.fn(
    async (command: DeleteChannelMessage): Promise<ChannelMessage> =>
      tombstone(command.messageId === own.id ? own : foreign),
  );
  const loadHistory = vi.fn(async () => ({ messages: [own, foreign] }));
  const adapter: ChannelMessagesWithHistoryAdapter = {
    loadHistory,
    connect: vi.fn(async (_context, next) => {
      listener = next;
      next.onStatus('connected');
      return { send: vi.fn(), edit: vi.fn(), delete: remove, close: vi.fn() };
    }),
  };
  return {
    adapter,
    loadHistory,
    remove,
    emit: (message: ChannelMessage) => listener.onMessage(message),
  };
}
function show(test: ReturnType<typeof fixture>, moderator = false) {
  return render(
    <ChannelConversation
      serverName="Community"
      serverId="server"
      channelId="channel"
      channelName="general"
      adapter={test.adapter}
      canManageMessages={moderator}
      back={vi.fn()}
    />,
  );
}
function selectDelete(sequence = 1) {
  fireEvent.click(
    screen.getByRole('button', { name: `Eliminar mensaje ${sequence}` }),
  );
}

describe('Web message deletion controls', () => {
  it('offers direct edit/delete controls only for the author or authorized moderator', async () => {
    const test = fixture();
    const view = show(test);
    await screen.findByText(own.content!);
    expect(
      screen.getByRole('button', { name: 'Editar mensaje 1' }),
    ).toBeEnabled();
    expect(
      screen.getByRole('button', { name: 'Eliminar mensaje 1' }),
    ).toBeEnabled();
    expect(
      screen.queryByRole('button', { name: 'Eliminar mensaje 2' }),
    ).toBeNull();
    view.unmount();
    show(test, true);
    await screen.findByText(foreign.content!);
    expect(
      screen.queryByRole('button', { name: 'Editar mensaje 2' }),
    ).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Eliminar mensaje 2' }),
    ).toBeEnabled();
    expect(test.remove).not.toHaveBeenCalled();
  });
  it('labels the direct action group and retains confirmation before any delete', async () => {
    const test = fixture();
    show(test);
    await screen.findByText(own.content!);
    const group = screen.getByRole('group', { name: 'Acciones del mensaje 1' });
    expect(within(group).getAllByRole('button')).toHaveLength(2);
    const action = within(group).getByRole('button', {
      name: 'Eliminar mensaje 1',
    });
    action.focus();
    fireEvent.click(action);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(action).toHaveFocus();
    expect(test.remove).not.toHaveBeenCalled();
  });
  it('requires confirmation, traps focus, preserves drafts and focuses the next message after deletion', async () => {
    const test = fixture();
    let resolve!: (message: ChannelMessage) => void;
    test.remove.mockImplementationOnce(
      () =>
        new Promise((complete) => {
          resolve = complete;
        }),
    );
    show(test);
    await screen.findByText(own.content!);
    const composer = screen.getByRole('textbox', {
      name: 'Mensaje para #general',
    });
    fireEvent.change(composer, { target: { value: 'Preserved draft' } });
    selectDelete();
    let dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByRole('button', { name: 'Cancelar' }),
    ).toHaveFocus();
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(
      within(dialog).getByRole('button', { name: 'Eliminar' }),
    ).toHaveFocus();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(test.remove).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Eliminar mensaje 1' }),
    ).toHaveFocus();
    selectDelete();
    dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Eliminar' }));
    expect(
      within(dialog).getByRole('button', { name: 'Cancelar' }),
    ).toBeDisabled();
    expect(screen.getByText(own.content!)).toBeInTheDocument();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await act(async () => resolve(tombstone(own)));
    expect(screen.queryByText(own.content!)).toBeNull();
    expect(screen.getByText(foreign.content!).closest('article')).toHaveFocus();
    expect(composer).toHaveValue('Preserved draft');
    expect(test.remove).toHaveBeenCalledOnce();
  });
  it('recovers connection and failed history inside the modal before explicit delete retry', async () => {
    const test = fixture();
    test.remove.mockRejectedValueOnce(
      new ChannelMessagesError('', 'uncertain'),
    );
    show(test);
    await screen.findByText(own.content!);
    selectDelete();
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
    const reconnect = await screen.findByRole('button', {
      name: 'Reconectar',
    });
    expect(reconnect.closest('[role="dialog"]')).toBeInTheDocument();
    expect(document.querySelector<HTMLElement>('.messages-view')!.inert).toBe(
      true,
    );
    expect(screen.getByRole('button', { name: 'Eliminar' })).toBeDisabled();
    test.loadHistory.mockRejectedValueOnce(new Error('History unavailable'));
    fireEvent.click(reconnect);
    const dialog = screen.getByRole('dialog');
    const retryHistory = await within(dialog).findByRole('button', {
      name: 'Reintentar historial',
    });
    expect(test.adapter.connect).toHaveBeenCalledTimes(2);
    expect(test.remove).toHaveBeenCalledOnce();
    let resolve!: (page: { messages: ChannelMessage[] }) => void;
    test.loadHistory.mockImplementationOnce(
      () =>
        new Promise((complete) => {
          resolve = complete;
        }),
    );
    fireEvent.click(retryHistory);
    expect(
      within(dialog).getByRole('button', { name: 'Actualizando historial…' }),
    ).toBeDisabled();
    expect(
      within(dialog).getByRole('button', { name: 'Eliminar' }),
    ).toBeDisabled();
    await act(async () => resolve({ messages: [own, foreign] }));
    expect(
      within(dialog).getByRole('button', { name: 'Eliminar' }),
    ).toBeEnabled();
    expect(test.remove).toHaveBeenCalledOnce();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Eliminar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(test.remove).toHaveBeenCalledTimes(2);
  });
  it.each([1, 2])(
    'restores focus after remote deletion while message %i action is focused',
    async (sequence) => {
      const test = fixture();
      show(test, true);
      await screen.findByText(own.content!);
      screen
        .getByRole('button', { name: `Eliminar mensaje ${sequence}` })
        .focus();
      act(() => test.emit(tombstone(sequence === 1 ? own : foreign)));
      expect(screen.queryByRole('menu')).toBeNull();
      const target =
        sequence === 1
          ? screen.getByText(foreign.content!).closest('article')
          : screen.getByRole('textbox', { name: 'Mensaje para #general' });
      await waitFor(() => expect(target).toHaveFocus());
      expect(test.remove).not.toHaveBeenCalled();
    },
  );
  it('focuses the inline editor from the direct edit action', async () => {
    const test = fixture();
    show(test);
    await screen.findByText(own.content!);
    fireEvent.click(screen.getByRole('button', { name: 'Editar mensaje 1' }));
    expect(
      screen.getByRole('textbox', { name: 'Editar mensaje' }),
    ).toHaveFocus();
  });
  it('does not restore an old action focus into a reused conversation after navigation', async () => {
    const test = fixture();
    const view = show(test);
    await screen.findByText(own.content!);
    screen.getByRole('button', { name: 'Eliminar mensaje 1' }).focus();
    view.rerender(
      <ChannelConversation
        serverName="Community"
        serverId="server"
        channelId="another-channel"
        channelName="another"
        adapter={test.adapter}
        back={vi.fn()}
      />,
    );
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(
      screen.getByRole('textbox', { name: 'Mensaje para #another' }),
    ).not.toHaveFocus();
  });
  it('keeps safe errors and offers an explicit retry', async () => {
    const test = fixture();
    test.remove.mockRejectedValueOnce(
      new ChannelMessagesError('private detail', 'unavailable'),
    );
    show(test);
    await screen.findByText(own.content!);
    selectDelete();
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
    await screen.findByText(/No pudimos eliminar este mensaje/);
    expect(screen.queryByText(/private detail/)).toBeNull();
    expect(screen.getByText(own.content!)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(test.remove).toHaveBeenCalledTimes(2);
  });
  it('closes a confirmation or editor when another session removes the selected message', async () => {
    const test = fixture();
    show(test, true);
    await screen.findByText(own.content!);
    fireEvent.click(screen.getByRole('button', { name: 'Editar mensaje 1' }));
    act(() => test.emit(tombstone(own)));
    expect(
      screen.queryByRole('textbox', { name: 'Editar mensaje' }),
    ).toBeNull();
    selectDelete(2);
    act(() => test.emit(tombstone(foreign)));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(test.remove).not.toHaveBeenCalled();
    expect(
      screen.getByRole('textbox', { name: 'Mensaje para #general' }),
    ).toHaveFocus();
  });
});
