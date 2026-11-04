import { ChannelConversation } from '../messages/ChannelConversation';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  DirectMessagesProvider,
  clearActiveSession,
  setActiveSession,
  type DirectAdapter,
  type DirectSession,
  type ChannelMessagesWithHistoryAdapter,
} from '@discordia/shared';
import {
  bindWebDirectLifecycle,
  ConnectedDirectMessages,
  DirectMessageAction,
  DirectMessagesEntry,
} from './DirectSession';
const me = '00000000-0000-4000-8000-000000000001',
  peer = '00000000-0000-4000-8000-000000000002';
const timestamp = '2026-11-03T12:00:00Z';
afterEach(() => {
  cleanup();
  clearActiveSession();
  window.location.hash = '';
  vi.restoreAllMocks();
});
it('binds hidden/visible and online events and removes all lifecycle handlers', () => {
  const owner = { suspend: vi.fn(), resume: vi.fn(), start: vi.fn() };
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  const dispose = bindWebDirectLifecycle(owner as unknown as DirectSession);
  expect(owner.suspend).toHaveBeenCalledOnce();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('online'));
  expect(owner.resume).toHaveBeenCalledOnce();
  expect(owner.start).toHaveBeenCalledOnce();
  dispose();
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('online'));
  expect(owner.resume).toHaveBeenCalledOnce();
  expect(owner.start).toHaveBeenCalledOnce();
});
it('starts from account identity, sends through Shared and hides tombstone actions', async () => {
  setActiveSession({
    identity: { userId: me, sessionId: me, isStaff: false },
    accessToken: 'test-access',
    tokenType: 'Bearer',
    accessTokenExpiresAt: timestamp,
    sessionExpiresAt: timestamp,
  });
  const conversation = '00000000-0000-4000-8000-000000000003';
  const summary = {
    id: conversation,
    participants: [me, peer] as [string, string],
    created_at: timestamp,
    updated_at: timestamp,
    last_sequence: '1',
  };
  let saved:
    Awaited<ReturnType<DirectAdapter['history']>>['items'][number] | undefined;
  const command = vi.fn(async (command) => {
    if (command.type === 'dm.send.v1')
      saved = {
        id: me,
        conversation_id: conversation,
        author_id: me,
        recipient_id: peer,
        client_message_id: command.client_message_id,
        content: command.content,
        sequence: '1',
        created_at: timestamp,
        revision: 0,
        edited_at: null,
        deleted_at: null,
      };
    else if (command.type === 'dm.delete.v1')
      saved = { ...saved!, content: null, revision: 2, deleted_at: timestamp };
    else
      saved = {
        ...saved!,
        content: command.content,
        revision: 1,
        edited_at: timestamp,
      };
    return saved!;
  });
  const adapter: DirectAdapter = {
    connect: (listener) => {
      queueMicrotask(() => listener.ready());
      return { command, close: vi.fn() };
    },
    list: async () => ({ items: saved ? [summary] : [], next_cursor: null }),
    withRecipient: async () => (saved ? summary : null),
    history: async () => ({
      items: saved ? [saved] : [],
      has_more: false,
      next_cursor: null,
      through: saved ? '1' : '0',
    }),
  };
  const names = async () =>
    new Map([[peer, { displayName: 'Ana', avatarUrl: null }]]);
  const bind = () => () => {};
  const channel: ChannelMessagesWithHistoryAdapter = {
    loadHistory: async () => ({
      messages: [
        {
          id: peer,
          authorId: peer,
          recipientId: me,
          serverId: me,
          channelId: me,
          clientMessageId: peer,
          sequence: 1,
          content: 'Channel greeting',
          createdAt: timestamp,
          own: false,
        },
      ],
    }),
    connect: async (_context, listener) => {
      listener.onStatus('connected');
      return { send: vi.fn(), close: vi.fn() };
    },
  };
  const channelNames = async () => new Map([[peer, 'Ana']]);
  render(
    <DirectMessagesProvider
      adapter={adapter}
      names={names}
      bindLifecycle={bind}
    >
      <DirectMessageAction recipient={{ userId: me, name: 'Self' }} />
      <ChannelConversation
        serverName="Community"
        serverId={me}
        channelName="general"
        channelId={me}
        adapter={channel}
        back={vi.fn()}
        profileNamesReader={channelNames}
      />
      <ConnectedDirectMessages />
    </DirectMessagesProvider>,
  );
  expect(screen.queryByText('Enviar mensaje')).not.toBeInTheDocument();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Mensaje directo a Ana' }),
  );
  expect(window.location.hash).toBe('#direct');
  await waitFor(() =>
    expect(screen.getAllByText('Conectado').length).toBeGreaterThan(0),
  );
  fireEvent.change(screen.getByLabelText('Mensaje para Ana'), {
    target: { value: 'Hello' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
  await waitFor(() => expect(screen.getByText('Hello')).toBeInTheDocument());
  expect(command.mock.calls[0][0].recipient_id).toBe(peer);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Editar' })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
  fireEvent.change(screen.getByLabelText('Editar mensaje'), {
    target: { value: 'Edited' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
  await waitFor(() => expect(screen.getByText('Edited')).toBeInTheDocument());
  fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
  expect(command).toHaveBeenCalledTimes(2);
  fireEvent.click(
    screen.getByRole('button', { name: 'Confirmar eliminación' }),
  );
  await waitFor(() =>
    expect(screen.getByText('Mensaje eliminado')).toBeInTheDocument(),
  );
  expect(
    screen.queryByRole('button', { name: 'Editar' }),
  ).not.toBeInTheDocument();
  await act(async () => {});
});

it('keeps the direct-message destination visible when its session owner is unavailable', () => {
  const close = vi.fn();
  render(
    <>
      <DirectMessagesEntry expanded={false} close={close} />
      <ConnectedDirectMessages />
    </>,
  );
  const entry = screen.getByRole('button', { name: 'Mensajes directos' });
  expect(entry).toBeEnabled();
  fireEvent.click(entry);
  expect(close).toHaveBeenCalledOnce();
  expect(window.location.hash).toBe('#direct');
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Cerrá sesión y volvé a ingresar',
  );
});
