import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ChannelMessagesError,
  setActiveSession,
  clearActiveSession,
  type ChannelMessage,
  type ChannelMessagesWithHistoryAdapter,
  type ChannelMessagesListener,
  type SendChannelMessage,
} from '@discordia/shared';
import { ChannelConversation } from './ChannelConversation';
import { PublicProfileProvider } from '../profile/ConnectedPublicProfile';
import {
  publicReaderFixture,
  publicTarget,
} from '../../../../../packages/shared/src/profile/publicProfile.test-support';
import { session as profileSession } from '../../../../../scripts/memberRolesPanel.fixtures';

afterEach(cleanup);

it('opens the message author public account without confusing message/channel identifiers', async () => {
  setActiveSession(profileSession);
  const publicReader = publicReaderFixture();
  const adapter: ChannelMessagesWithHistoryAdapter = {
    loadHistory: async () => ({
      messages: [
        { ...confirmed('Other author'), authorId: publicTarget, own: false },
      ],
    }),
    connect: async (_context, listener) => {
      listener.onStatus('connected');
      return { send: vi.fn(), close: vi.fn() };
    },
  };
  render(
    <PublicProfileProvider adapter={publicReader}>
      <ChannelConversation
        serverName="Community"
        serverId={context.serverId}
        channelName="general"
        channelId={context.channelId}
        adapter={adapter}
        back={vi.fn()}
      />
    </PublicProfileProvider>,
  );
  const triggers = await screen.findAllByRole('button', {
    name: /^Ver perfil/,
  });
  fireEvent.click(triggers[0]);
  await screen.findByText('Public biography');
  expect(publicReader.readProfile.mock.calls[0][0]).toBe(publicTarget);
  clearActiveSession();
});

const context = { serverId: 'server-1', channelId: 'channel-1' };

function confirmed(
  content: string,
  clientMessageId = 'client-1',
): ChannelMessage {
  return {
    id: 'message-1',
    ...context,
    authorId: 'author-1',
    clientMessageId,
    sequence: 1,
    content,
    createdAt: '2026-09-18T20:00:00.000Z',
    own: true,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function show(adapter: ChannelMessagesWithHistoryAdapter) {
  render(
    <ChannelConversation
      serverName="Comunidad"
      serverId={context.serverId}
      channelName="general"
      channelId={context.channelId}
      adapter={adapter}
      back={vi.fn()}
    />,
  );
}

describe('channel conversation', () => {
  it('shows connecting, then connected, before enabling the composer', async () => {
    let connect!: (
      connection: Awaited<
        ReturnType<ChannelMessagesWithHistoryAdapter['connect']>
      >,
    ) => void;
    const opening = new Promise<
      Awaited<ReturnType<ChannelMessagesWithHistoryAdapter['connect']>>
    >((resolve) => {
      connect = resolve;
    });
    let listener!: ChannelMessagesListener;
    const adapter: ChannelMessagesWithHistoryAdapter = {
      loadHistory: async () => ({ messages: [] }),
      connect: vi.fn((_context, next) => {
        listener = next;
        return opening;
      }),
    };
    show(adapter);

    expect(screen.getByRole('status')).toHaveTextContent('Conectando…');
    expect(
      screen.getByRole('button', { name: 'Enviar mensaje' }),
    ).toBeDisabled();
    act(() => listener.onStatus('connected'));
    expect(screen.getByRole('status')).toHaveTextContent('Conectando…');
    expect(
      screen.getByRole('button', { name: 'Enviar mensaje' }),
    ).toBeDisabled();

    await act(async () => {
      connect({ send: vi.fn(), close: vi.fn() });
      await opening;
    });

    expect(screen.getByRole('status')).toHaveTextContent('Conectado');
    fireEvent.change(screen.getByLabelText('Mensaje para #general'), {
      target: { value: 'Draft' },
    });
    expect(
      screen.getByRole('button', { name: 'Enviar mensaje' }),
    ).toBeEnabled();
  });

  it('offers a focusable retry after the connection closes', async () => {
    const retryHistory =
      deferred<
        Awaited<ReturnType<ChannelMessagesWithHistoryAdapter['loadHistory']>>
      >();
    const listeners: ChannelMessagesListener[] = [];
    const adapter: ChannelMessagesWithHistoryAdapter = {
      loadHistory: vi
        .fn<ChannelMessagesWithHistoryAdapter['loadHistory']>()
        .mockResolvedValueOnce({ messages: [] })
        .mockReturnValueOnce(retryHistory.promise),
      connect: vi.fn(async (_context, listener) => {
        listeners.push(listener);
        listener.onStatus('connected');
        return { send: vi.fn(), close: vi.fn() };
      }),
    };
    show(adapter);
    await screen.findByText('Conectado', { selector: '[role="status"]' });
    await screen.findByRole('heading', { name: 'Este canal recién empieza' });

    act(() => listeners[0].onStatus('closed'));
    expect(
      await screen.findByText('Desconectado', { selector: '[role="status"]' }),
    ).toHaveTextContent('Desconectado');
    const retry = screen.getByRole('button', { name: 'Reintentar conexión' });
    retry.focus();
    expect(retry).toHaveFocus();
    fireEvent.click(retry);
    await waitFor(() => expect(adapter.connect).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(adapter.loadHistory).toHaveBeenCalledTimes(2));
    const connected = await screen.findByText('Conectado', {
      selector: '[role="status"]',
    });
    expect(
      await screen.findByText('Cargando historial…', {
        selector: '[role="status"]',
      }),
    ).toBeInTheDocument();
    expect(connected).toHaveTextContent('Conectado');
    expect(connected).toBeInTheDocument();

    await act(async () => {
      retryHistory.resolve({ messages: [] });
      await retryHistory.promise;
    });
    expect(
      screen.queryByText('Cargando historial…', {
        selector: '[role="status"]',
      }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByRole('heading', { name: 'Este canal recién empieza' }),
    ).toBeInTheDocument();
    expect(adapter.connect).toHaveBeenCalledTimes(2);
  });

  it('retains the draft and hides transport details after a failed connection', async () => {
    const adapter: ChannelMessagesWithHistoryAdapter = {
      loadHistory: async () => ({ messages: [] }),
      connect: vi
        .fn()
        .mockRejectedValueOnce(new Error('private handshake detail'))
        .mockImplementation(
          async (_context, listener: ChannelMessagesListener) => {
            listener.onStatus('connected');
            return { send: vi.fn(), close: vi.fn() };
          },
        ),
    };
    show(adapter);
    await screen.findByRole('button', { name: 'Reintentar conexión' });
    const draft = screen.getByLabelText('Mensaje para #general');
    fireEvent.change(draft, { target: { value: 'No borrar' } });

    expect(
      screen.getByText(
        'No pudimos completar la operación. Intentá nuevamente.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('private handshake detail')).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Reintentar conexión' }),
    );
    await screen.findByText('Conectado');
    expect(draft).toHaveValue('No borrar');
  });

  it('rejects invalid drafts before calling the adapter', async () => {
    const send = vi.fn();
    const adapter: ChannelMessagesWithHistoryAdapter = {
      loadHistory: async () => ({ messages: [] }),
      async connect(_context, listener) {
        listener.onStatus('connected');
        return { send, close: vi.fn() };
      },
    };
    show(adapter);
    await screen.findByText('Conectado');
    const draft = screen.getByLabelText('Mensaje para #general');

    for (const [value, feedback] of [
      ['', 'Escribí un mensaje antes de enviarlo.'],
      ['  \n', 'Escribí un mensaje antes de enviarlo.'],
      ['hola\0mundo', 'El mensaje contiene un carácter no válido.'],
      ['a'.repeat(2001), 'El mensaje puede tener hasta 2000 caracteres.'],
    ]) {
      fireEvent.change(draft, { target: { value } });
      fireEvent.submit(draft.closest('form')!);
      expect(screen.getByText(feedback)).toBeInTheDocument();
      expect(draft).toHaveValue(value.replace(/[\r\n]/g, ''));
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('prevents duplicate submit while pending and displays one confirmation', async () => {
    let resolveSend!: (message: ChannelMessage) => void;
    const pending = new Promise<ChannelMessage>((resolve) => {
      resolveSend = resolve;
    });
    const send = vi.fn((_command: SendChannelMessage) => pending);
    const adapter: ChannelMessagesWithHistoryAdapter = {
      loadHistory: async () => ({ messages: [] }),
      async connect(_context, listener) {
        listener.onStatus('connected');
        return { send, close: vi.fn() };
      },
    };
    show(adapter);
    await screen.findByText('Conectado');
    const draft = screen.getByLabelText('Mensaje para #general');
    fireEvent.change(draft, { target: { value: 'Mensaje confirmado' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));

    expect(
      screen.getByRole('button', { name: 'Enviando mensaje' }),
    ).toBeDisabled();
    expect(draft).toHaveAttribute('readonly');
    fireEvent.submit(draft.closest('form')!);
    expect(send).toHaveBeenCalledOnce();
    await act(async () => {
      resolveSend(
        confirmed('Mensaje confirmado', send.mock.calls[0][0].clientMessageId),
      );
      await pending;
    });
    expect(screen.getAllByText('Mensaje confirmado')).toHaveLength(1);
    expect(draft).toHaveValue('');
  });

  it('releases a pending composer on closure and ignores its late acknowledgement', async () => {
    const oldResult = deferred<ChannelMessage>();
    const retryResult = deferred<ChannelMessage>();
    const listeners: ChannelMessagesListener[] = [];
    const oldSend = vi.fn((_command: SendChannelMessage) => oldResult.promise);
    const retrySend = vi.fn(
      (_command: SendChannelMessage) => retryResult.promise,
    );
    const adapter: ChannelMessagesWithHistoryAdapter = {
      loadHistory: async () => ({ messages: [] }),
      connect: vi.fn(async (_context, listener) => {
        listeners.push(listener);
        listener.onStatus('connected');
        return {
          send: listeners.length === 1 ? oldSend : retrySend,
          close: vi.fn(),
        };
      }),
    };
    show(adapter);
    await screen.findByText('Conectado');
    const draft = screen.getByLabelText('Mensaje para #general');
    fireEvent.change(draft, { target: { value: 'Reintentar tras el cierre' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    expect(draft).toHaveAttribute('readonly');

    act(() => listeners[0].onStatus('closed'));
    expect(draft).toBeEnabled();
    expect(draft).toHaveValue('Reintentar tras el cierre');
    fireEvent.click(
      screen.getByRole('button', { name: 'Reintentar conexión' }),
    );
    await waitFor(() => expect(adapter.connect).toHaveBeenCalledTimes(2));
    await screen.findByText('Conectado');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));

    expect(retrySend).toHaveBeenCalledOnce();
    expect(retrySend.mock.calls[0][0].clientMessageId).toBe(
      oldSend.mock.calls[0][0].clientMessageId,
    );
    await act(async () => {
      retryResult.resolve(
        confirmed(
          'Reintentar tras el cierre',
          retrySend.mock.calls[0][0].clientMessageId,
        ),
      );
      await retryResult.promise;
    });
    expect(screen.getAllByText('Reintentar tras el cierre')).toHaveLength(1);
    expect(draft).toHaveValue('');

    await act(async () => {
      oldResult.resolve(
        confirmed(
          'Late result from old connection',
          oldSend.mock.calls[0][0].clientMessageId,
        ),
      );
      await oldResult.promise;
      await Promise.resolve();
    });
    expect(screen.getAllByText('Reintentar tras el cierre')).toHaveLength(1);
    expect(screen.queryByText('Late result from old connection')).toBeNull();
  });

  it.each([
    ['forbidden', 'No tenés permiso para usar este canal.'],
    ['validation', 'El mensaje no es válido.'],
    ['connection', 'La conexión se cerró. Volvé a intentarlo.'],
  ] as const)(
    'keeps the draft after a %s send failure',
    async (code, feedback) => {
      const connect = vi.fn(
        async (_context, listener: ChannelMessagesListener) => {
          listener.onStatus('connected');
          return {
            send: vi
              .fn()
              .mockRejectedValue(new ChannelMessagesError(feedback, code)),
            close: vi.fn(),
          };
        },
      );
      const adapter: ChannelMessagesWithHistoryAdapter = {
        loadHistory: async () => ({ messages: [] }),
        connect,
      };
      show(adapter);
      await screen.findByText('Conectado');
      const draft = screen.getByLabelText('Mensaje para #general');
      fireEvent.change(draft, { target: { value: 'Conservar este borrador' } });
      fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));

      expect(await screen.findByText(feedback)).toBeInTheDocument();
      expect(draft).toHaveValue('Conservar este borrador');
      if (code === 'forbidden') {
        fireEvent.click(
          screen.getByRole('button', { name: 'Reintentar conexión' }),
        );
        await waitFor(() => expect(connect).toHaveBeenCalledTimes(2));
        expect(await screen.findByText('Conectado')).toBeInTheDocument();
        expect(draft).toBeEnabled();
      }
    },
  );

  it('shows recent messages and lets a keyboard user load older history', async () => {
    const older = {
      ...confirmed('Primero', 'client-older'),
      id: 'message-older',
      sequence: 1,
    };
    const recent = {
      ...confirmed('Después'),
      id: 'message-recent',
      sequence: 2,
    };
    const loadHistory = vi
      .fn()
      .mockResolvedValueOnce({
        messages: [recent],
        nextCursor: 2,
      })
      .mockResolvedValueOnce({ messages: [older] });
    const adapter: ChannelMessagesWithHistoryAdapter = {
      loadHistory,
      async connect(_context, listener) {
        listener.onStatus('connected');
        return { send: vi.fn(), close: vi.fn() };
      },
    };
    show(adapter);
    await screen.findByText('Después');
    const button = screen.getByRole('button', {
      name: 'Cargar mensajes anteriores',
    });
    button.focus();
    expect(button).toHaveFocus();
    fireEvent.click(button);
    await screen.findByText('Primero');
    expect(
      screen.getAllByRole('article').map((item) => item.textContent),
    ).toEqual([
      expect.stringContaining('Primero'),
      expect.stringContaining('Después'),
    ]);
    expect(loadHistory).toHaveBeenLastCalledWith({
      serverId: context.serverId,
      channelId: context.channelId,
      before: 2,
      signal: expect.any(AbortSignal),
    });
  });
});

describe('Web message editing', () => {
  function editingAdapter() {
    let listener!: ChannelMessagesListener;
    const original = confirmed('Original');
    const edit = vi.fn(async (command: { content: string }) => ({
      ...original,
      content: command.content,
      revision: 1,
      editedAt: '2026-10-05T12:00:00Z',
    }));
    const adapter: ChannelMessagesWithHistoryAdapter = {
      loadHistory: async () => ({
        messages: [
          original,
          {
            ...original,
            id: 'foreign',
            sequence: 2,
            clientMessageId: 'foreign-client',
            own: false,
            content: 'Foreign',
          },
        ],
      }),
      async connect(_context, next) {
        listener = next;
        next.onStatus('connected');
        return { send: vi.fn(), edit, close: vi.fn() };
      },
    };
    return {
      adapter,
      edit,
      emit: (message: ChannelMessage) => listener.onMessage(message),
    };
  }
  it('offers editing only to the author, supports Escape, saves and shows remote updates', async () => {
    const test = editingAdapter();
    show(test.adapter);
    await screen.findByText('Original');
    expect(
      screen.getAllByRole('group', { name: /Acciones del mensaje/ }),
    ).toHaveLength(1);
    const composer = screen.getByLabelText('Mensaje para #general');
    fireEvent.change(composer, { target: { value: 'New draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Editar mensaje 1' }));
    const editor = screen.getByRole('textbox', { name: 'Editar mensaje' });
    expect(editor).toHaveFocus();
    fireEvent.input(editor, { target: { innerText: 'Discard' } });
    fireEvent.keyDown(editor, { key: 'Escape' });
    expect(test.edit).not.toHaveBeenCalled();
    expect(
      screen.getByRole('button', { name: 'Editar mensaje 1' }),
    ).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Editar mensaje 1' }));
    fireEvent.input(screen.getByRole('textbox', { name: 'Editar mensaje' }), {
      target: { innerText: 'Corrected' },
    });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Editar mensaje' }), {
      key: 'Enter',
    });
    await screen.findByText('Corrected');
    expect(screen.getByText('editado')).toBeInTheDocument();
    expect(composer).toHaveValue('New draft');
    act(() =>
      test.emit({
        ...confirmed('Newest'),
        revision: 2,
        editedAt: '2026-10-05T13:00:00Z',
      }),
    );
    expect(screen.getByText('Newest')).toBeInTheDocument();
    expect(screen.queryByText('Corrected')).toBeNull();
  });
  it('keeps the editor after validation and backend errors and disables pending operations', async () => {
    const test = editingAdapter();
    show(test.adapter);
    await screen.findByText('Original');
    fireEvent.click(screen.getByRole('button', { name: 'Editar mensaje 1' }));
    const editor = screen.getByRole('textbox', { name: 'Editar mensaje' });
    fireEvent.input(editor, { target: { innerText: ' ' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Editar mensaje' }), {
      key: 'Enter',
    });
    expect(
      screen.getByText('Escribí un mensaje antes de enviarlo.'),
    ).toBeInTheDocument();
    test.edit.mockRejectedValueOnce(new ChannelMessagesError('', 'not_found'));
    fireEvent.input(editor, { target: { innerText: 'Keep draft' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Editar mensaje' }), {
      key: 'Enter',
    });
    await screen.findByText('Este mensaje ya no está disponible para editar.');
    expect(editor.innerText).toBe('Keep draft');
    const pending = deferred<Awaited<ReturnType<typeof test.edit>>>();
    test.edit.mockReturnValueOnce(pending.promise);
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Editar mensaje' }), {
      key: 'Enter',
    });
    expect(editor).toHaveAttribute('aria-busy', 'true');
    expect(editor).toHaveAttribute('contenteditable', 'false');
    expect(
      screen.getByRole('button', { name: 'Enviar mensaje' }),
    ).toBeDisabled();
    await act(async () => {
      pending.resolve({
        ...confirmed('Keep draft'),
        content: 'Keep draft',
        revision: 1,
        editedAt: '2026-10-05T12:00:00Z',
      });
    });
  });
});

it('refreshes represented author photos on reconnect while retaining the draft', async () => {
  setActiveSession({
    accessToken: 'test',
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2099-01-01T00:00:00Z',
    sessionExpiresAt: '2099-01-08T00:00:00Z',
    identity: { userId: 'author-1', sessionId: 'login', isStaff: false },
  });
  const listeners: ChannelMessagesListener[] = [];
  const reader = vi
    .fn()
    .mockResolvedValue(
      new Map([
        [
          'author-1',
          { displayName: 'Ana', avatarUrl: 'https://images.test/old.png' },
        ],
      ]),
    );
  const adapter: ChannelMessagesWithHistoryAdapter = {
    loadHistory: vi
      .fn()
      .mockResolvedValue({ messages: [confirmed('History')] }),
    connect: vi.fn(async (_context, listener) => {
      listeners.push(listener);
      listener.onStatus('connected');
      return { send: vi.fn(), close: vi.fn() };
    }),
  };
  try {
    const view = render(
      <ChannelConversation
        serverName="Community"
        {...context}
        channelName="general"
        adapter={adapter}
        profileSummariesReader={reader}
      />,
    );
    await waitFor(() =>
      expect(
        view.container
          .querySelector('.message-avatar img')
          ?.getAttribute('src'),
      ).toBe('https://images.test/old.png'),
    );
    expect(reader).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText('Mensaje para #general'), {
      target: { value: 'Retained draft' },
    });
    reader.mockResolvedValue(
      new Map([
        [
          'author-1',
          { displayName: 'Ana', avatarUrl: 'https://images.test/new.png' },
        ],
      ]),
    );
    act(() => listeners[0].onStatus('closed'));
    fireEvent.click(
      screen.getByRole('button', { name: 'Reintentar conexión' }),
    );
    await waitFor(() =>
      expect(
        view.container
          .querySelector('.message-avatar img')
          ?.getAttribute('src'),
      ).toBe('https://images.test/new.png'),
    );
    expect(screen.getByLabelText('Mensaje para #general')).toHaveValue(
      'Retained draft',
    );
    expect(adapter.connect).toHaveBeenCalledTimes(2);
    expect(reader).toHaveBeenCalledTimes(2);
  } finally {
    cleanup();
    clearActiveSession();
  }
});
