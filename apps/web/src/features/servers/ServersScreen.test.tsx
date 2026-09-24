import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setAuthenticatedUser,
  ServerError,
  ChannelMessagesError,
  mockServersAdapter,
  mockChannelMessagesAdapter,
  type ChannelMessagesAdapter,
  type ServersAdapter,
  type UnreadAdapter,
} from '@discordia/shared';
import { ServersScreen } from './ServersScreen';

const user = { displayName: 'Demo', email: 'demo@example.test' };
const serverDetail = {
  id: 'server-1',
  name: 'La Taberna',
  canDeleteChannels: true,
  channels: [
    { id: 'text-1', name: 'general', kind: 'text' as const },
    { id: 'voice-1', name: 'general-voice', kind: 'voice' as const },
  ],
};
beforeEach(() => {
  clearActiveSession();
  setAuthenticatedUser(user);
  window.history.replaceState(null, '', '/home');
});
afterEach(cleanup);
function show(
  adapter: ServersAdapter = mockServersAdapter,
  messagesAdapter: ChannelMessagesAdapter = mockChannelMessagesAdapter,
  unreadAdapter?: UnreadAdapter,
) {
  render(
    <ServersScreen
      user={user}
      profile={vi.fn()}
      logout={vi.fn()}
      logoutBusy={false}
      logoutError=""
      adapter={adapter}
      messagesAdapter={messagesAdapter}
      unreadAdapter={unreadAdapter}
    />,
  );
}
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

describe('Server UI journey', () => {
  it('creates from an empty list, opens default channels and navigates back', async () => {
    show();
    expect(screen.getByRole('status')).toBeInTheDocument();
    await screen.findByText('Tu comunidad empieza acá');
    click('Crear mi primer servidor');
    click('Crear servidor');
    expect(
      screen.getByText('Ingresá un nombre para el servidor.'),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Nombre del servidor'), {
      target: { value: 'La Taberna' },
    });
    click('Crear servidor');
    expect(screen.getByRole('button', { name: 'Creando…' })).toBeDisabled();
    await screen.findByRole('heading', { name: 'La Taberna' });
    expect(
      screen.getByRole('heading', { name: 'Canales de texto' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Canales de voz' }),
    ).toBeInTheDocument();
    expect(screen.getByText('general')).toBeInTheDocument();
    expect(screen.getByText('general-voice')).toBeInTheDocument();
    click('← Mis servidores');
    click(
      await screen
        .findByRole('button', { name: 'Abrir La Taberna' })
        .then((button) => button.getAttribute('aria-label')!),
    );
    await screen.findByRole('heading', { name: 'La Taberna' });
    window.history.replaceState(null, '', '/home');
    fireEvent.popState(window);
    await screen.findByRole('heading', { name: 'Mis servidores' });
  });
  it('allows canceling creation without adding a server', async () => {
    show();
    click('＋ Crear servidor');
    click('Cancelar');
    await screen.findByText('Tu comunidad empieza acá');
    click('＋ Crear servidor');
    click('← Mis servidores');
    await screen.findByRole('heading', { name: 'Mis servidores' });
  });
  it('retains the name after a failed create and allows a successful retry', async () => {
    const adapter = {
      ...mockServersAdapter,
      create: vi
        .fn()
        .mockRejectedValueOnce(new ServerError('No se pudo crear.'))
        .mockImplementation(mockServersAdapter.create),
    };
    show(adapter);
    click('＋ Crear servidor');
    fireEvent.change(screen.getByLabelText('Nombre del servidor'), {
      target: { value: 'Comunidad' },
    });
    click('Crear servidor');
    await screen.findByText('No se pudo crear.');
    expect(screen.getByLabelText('Nombre del servidor')).toHaveValue(
      'Comunidad',
    );
    click('Crear servidor');
    await screen.findByRole('heading', { name: 'Comunidad' });
  });
  it('handles list and missing-server failures with retry and back navigation', async () => {
    const adapter = {
      ...mockServersAdapter,
      list: vi
        .fn()
        .mockRejectedValueOnce(new Error('private'))
        .mockImplementation(mockServersAdapter.list),
    };
    show(adapter);
    click(
      await screen
        .findByRole('button', { name: 'Reintentar' })
        .then((button) => button.textContent!),
    );
    await screen.findByText('Tu comunidad empieza acá');
    window.history.pushState(null, '', '/home#server/missing');
    fireEvent.popState(window);
    await screen.findByText('Este servidor no está disponible.');
    click('← Mis servidores');
    await waitFor(() =>
      expect(
        screen.getByRole('heading', { name: 'Mis servidores' }),
      ).toBeInTheDocument(),
    );
  });
  it('opens a text channel, validates the composer and sends one message', async () => {
    show();
    await screen.findByText('Tu comunidad empieza acá');
    click('Crear mi primer servidor');
    fireEvent.change(screen.getByLabelText('Nombre del servidor'), {
      target: { value: 'Comunidad' },
    });
    click('Crear servidor');
    await screen.findByRole('heading', { name: 'Comunidad' });
    click('Abrir canal general');
    await screen.findByRole('heading', { name: '# general' });
    await screen.findByText('Conectado');
    click('Enviar mensaje');
    expect(
      screen.getByText('Escribí un mensaje antes de enviarlo.'),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Mensaje para #general'), {
      target: { value: 'Hola desde Web' },
    });
    click('Enviar mensaje');
    expect(screen.getByRole('button', { name: 'Enviando…' })).toBeDisabled();
    expect(await screen.findByText('Hola desde Web')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByLabelText('Mensaje para #general')).toHaveValue(''),
    );
    expect(screen.getAllByText('Hola desde Web')).toHaveLength(1);
    click('Volver a Comunidad');
    await screen.findByRole('heading', { name: 'Comunidad' });
  });

  it('loads older channel history and renders it in chronological order', async () => {
    const serversAdapter: ServersAdapter = {
      list: vi
        .fn()
        .mockResolvedValue({ servers: [serverDetail], nextCursor: null }),
      open: vi.fn().mockResolvedValue(serverDetail),
      create: vi.fn(),
      createChannel: vi.fn(),
      deleteChannel: vi.fn(),
    };
    const channelMessage = (sequence: number) => ({
      id: `message-${sequence}`,
      serverId: 'server-1',
      channelId: 'text-1',
      authorId: 'member-1',
      clientMessageId: `client-${sequence}`,
      sequence,
      content: `Mensaje ${sequence}`,
      createdAt: `2026-09-18T20:00:0${sequence}.000Z`,
      own: false,
    });
    const loadHistory = vi
      .fn()
      .mockResolvedValueOnce({
        messages: [channelMessage(2)],
        nextCursor: 'older',
      })
      .mockResolvedValueOnce({ messages: [channelMessage(1)] });
    const messagesAdapter: ChannelMessagesAdapter = {
      async connect(_context, listener) {
        listener.onStatus('connected');
        return {
          loadHistory,
          close: vi.fn(),
          send: vi.fn().mockResolvedValue(channelMessage(3)),
        };
      },
    };
    window.history.replaceState(
      null,
      '',
      '/home#server/server-1/channel/text-1',
    );
    show(serversAdapter, messagesAdapter);

    expect(await screen.findByText('Mensaje 2')).toBeInTheDocument();
    click('Cargar mensajes anteriores');
    expect(await screen.findByText('Mensaje 1')).toBeInTheDocument();
    expect(
      screen.getAllByText(/^Mensaje \d$/).map(({ textContent }) => textContent),
    ).toEqual(['Mensaje 1', 'Mensaje 2']);
    expect(loadHistory).toHaveBeenNthCalledWith(2, { cursor: 'older' });
  });

  it('keeps the draft when the channel denies sending', async () => {
    const server = {
      id: 'server-1',
      name: 'Servidor',
      channels: [{ id: 'channel-1', name: 'general', kind: 'text' as const }],
    };
    const serversAdapter: ServersAdapter = {
      list: vi.fn().mockResolvedValue({ servers: [server], nextCursor: null }),
      open: vi.fn().mockResolvedValue(server),
      create: vi.fn(),
      createChannel: vi.fn(),
      deleteChannel: vi.fn(),
    };
    const messagesAdapter: ChannelMessagesAdapter = {
      async connect(_context, listener) {
        listener.onStatus('connected');
        return {
          loadHistory: vi.fn().mockResolvedValue({ messages: [] }),
          close: vi.fn(),
          send: vi
            .fn()
            .mockRejectedValue(
              new ChannelMessagesError(
                'No tenés permiso para escribir acá.',
                'forbidden',
              ),
            ),
        };
      },
    };
    show(serversAdapter, messagesAdapter);
    click(
      await screen
        .findByRole('button', { name: 'Abrir Servidor' })
        .then((button) => button.getAttribute('aria-label')!),
    );
    await screen.findByRole('heading', { name: 'Servidor' });
    click('Abrir canal general');
    await screen.findByText('Conectado');
    fireEvent.change(screen.getByLabelText('Mensaje para #general'), {
      target: { value: 'No borrar' },
    });
    click('Enviar mensaje');
    expect(
      await screen.findByText('No tenés permiso para escribir acá.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Mensaje para #general')).toHaveValue(
      'No borrar',
    );
  });

  it('shows a next-page control until all member servers are loaded', async () => {
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      list: vi
        .fn()
        .mockResolvedValueOnce({
          servers: [{ id: 'server-1', name: 'La Taberna' }],
          nextCursor: 'cursor-1',
        })
        .mockResolvedValueOnce({
          servers: [{ id: 'server-2', name: 'Otra comunidad' }],
          nextCursor: null,
        }),
    };
    show(adapter);
    await screen.findByRole('button', { name: 'Abrir La Taberna' });
    click('Cargar más servidores');
    await screen.findByRole('button', { name: 'Abrir Otra comunidad' });
    expect(
      screen.queryByRole('button', { name: 'Cargar más servidores' }),
    ).toBeNull();
  });
  it('creates text or voice channels and refreshes the visible list', async () => {
    show();
    await screen.findByText('Tu comunidad empieza acá');
    click('＋ Crear servidor');
    fireEvent.change(screen.getByLabelText('Nombre del servidor'), {
      target: { value: 'La Taberna' },
    });
    click('Crear servidor');
    await screen.findByRole('heading', { name: 'La Taberna' });

    click('＋ Crear canal');
    click('Crear canal');
    expect(
      screen.getByText('Ingresá un nombre para el canal.'),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Nombre del canal'), {
      target: { value: ' Noticias ' },
    });
    fireEvent.change(screen.getByLabelText('Tipo de canal'), {
      target: { value: 'voice' },
    });
    fireEvent.change(screen.getByLabelText('Tema (opcional)'), {
      target: { value: ' Novedades de la comunidad ' },
    });
    click('Crear canal');
    expect(
      screen.getByRole('button', { name: 'Creando canal…' }),
    ).toBeDisabled();
    expect(
      await screen.findByText('Canal noticias creado.'),
    ).toBeInTheDocument();
    expect(await screen.findByText('noticias')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Canales de voz' }),
    ).toBeInTheDocument();
  });
  it('retains channel input after a safe remote failure and allows canceling', async () => {
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      open: vi.fn().mockResolvedValue(serverDetail),
      createChannel: vi
        .fn()
        .mockRejectedValue(
          new ServerError('Ya existe un canal con ese nombre.'),
        ),
    };
    window.history.replaceState(null, '', '/home#server/server-1');
    show(adapter);
    await screen.findByRole('heading', { name: 'La Taberna' });
    click('＋ Crear canal');
    fireEvent.change(screen.getByLabelText('Nombre del canal'), {
      target: { value: 'noticias' },
    });
    click('Crear canal');
    expect(
      await screen.findByText('Ya existe un canal con ese nombre.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Nombre del canal')).toHaveValue('noticias');
    click('Cancelar');
    expect(
      screen.queryByRole('heading', { name: 'Crear un canal' }),
    ).toBeNull();
  });
  it('shows deletion only when Servers grants the current capability', async () => {
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      open: vi
        .fn()
        .mockResolvedValue({ ...serverDetail, canDeleteChannels: false }),
    };
    window.history.replaceState(null, '', '/home#server/server-1');
    show(adapter);
    await screen.findByRole('heading', { name: 'La Taberna' });
    expect(
      screen.queryByRole('button', { name: 'Eliminar canal de texto general' }),
    ).toBeNull();
  });
  it('requires explicit confirmation and removes an accepted deletion from navigation', async () => {
    let channels = [...serverDetail.channels];
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      open: vi
        .fn()
        .mockImplementation(async () => ({ ...serverDetail, channels })),
      deleteChannel: vi
        .fn()
        .mockImplementation(async (_serverId, channelId) => {
          channels = channels.filter((channel) => channel.id !== channelId);
        }),
    };
    window.history.replaceState(null, '', '/home#server/server-1');
    show(adapter);
    await screen.findByRole('heading', { name: 'La Taberna' });
    click('Eliminar canal de texto general');
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'historial se borrará en segundo plano',
    );
    click('Cancelar');
    expect(adapter.deleteChannel).not.toHaveBeenCalled();

    click('Eliminar canal de texto general');
    click('Eliminar canal');
    expect(
      screen.getByText('Escribí el nombre exacto del canal para confirmar.'),
    ).toBeInTheDocument();
    expect(adapter.deleteChannel).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Escribí general para confirmar'), {
      target: { value: 'general' },
    });
    click('Eliminar canal');
    expect(
      screen.getByRole('button', { name: 'Eliminando canal…' }),
    ).toBeDisabled();
    expect(
      await screen.findByText(
        'Canal general retirado. Su historial se está borrando.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('general')).toBeNull();
    expect(
      screen.getByRole('heading', { name: 'La Taberna' }),
    ).toBeInTheDocument();
    expect(adapter.deleteChannel).toHaveBeenCalledExactlyOnceWith(
      'server-1',
      'text-1',
      'general',
    );
  });
  it('keeps the channel visible and offers a refresh after deletion is denied', async () => {
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      open: vi
        .fn()
        .mockResolvedValueOnce(serverDetail)
        .mockResolvedValue({ ...serverDetail, canDeleteChannels: false }),
      deleteChannel: vi
        .fn()
        .mockRejectedValue(
          new ServerError('Ya no tenés permiso para eliminar canales acá.'),
        ),
    };
    window.history.replaceState(null, '', '/home#server/server-1');
    show(adapter);
    await screen.findByRole('heading', { name: 'La Taberna' });
    click('Eliminar canal de texto general');
    fireEvent.change(screen.getByLabelText('Escribí general para confirmar'), {
      target: { value: 'general' },
    });
    click('Eliminar canal');
    expect(
      await screen.findByText('Ya no tenés permiso para eliminar canales acá.'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Eliminar canal de texto general' }),
    ).toBeInTheDocument();
    click('Actualizar canales');
    await waitFor(() => expect(adapter.open).toHaveBeenCalledTimes(2));
    expect(
      await screen.findByText(
        'Tus permisos cambiaron. Ya no podés eliminar canales acá.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Eliminar canal de texto general' }),
    ).toBeNull();
  });
});

it('switches text channels from contextual navigation using the existing route', async () => {
  const adapter: ServersAdapter = {
    list: vi
      .fn()
      .mockResolvedValue({ servers: [serverDetail], nextCursor: null }),
    open: vi.fn().mockResolvedValue({
      ...serverDetail,
      channels: [
        ...serverDetail.channels,
        { id: 'text-2', name: 'noticias', kind: 'text' },
      ],
    }),
    create: vi.fn(),
    createChannel: vi.fn(),
    deleteChannel: vi.fn(),
  };
  window.history.replaceState(null, '', '/home#server/server-1/channel/text-1');
  show(adapter);
  await screen.findByRole('heading', { name: '# general' });
  expect(
    screen.getByRole('button', { name: 'Ir al canal general' }),
  ).toHaveAttribute('aria-current', 'page');
  click('Ir al canal noticias');
  await screen.findByRole('heading', { name: '# noticias' });
  expect(window.location.hash).toBe('#server/server-1/channel/text-2');
  expect(
    screen.getByRole('button', { name: 'Ir al canal noticias' }),
  ).toHaveAttribute('aria-current', 'page');
  click('Volver a La Taberna');
  await screen.findByRole('heading', { name: 'La Taberna' });
});

it('shows aggregate server and channel unread indicators', async () => {
  const adapter: ServersAdapter = {
    ...mockServersAdapter,
    list: vi.fn().mockResolvedValue({
      servers: [{ id: serverDetail.id, name: serverDetail.name }],
      nextCursor: null,
    }),
    open: vi.fn().mockResolvedValue(serverDetail),
  };
  const unreadAdapter: UnreadAdapter = {
    readServer: vi.fn(async (id) => ({
      serverId: id,
      hasUnread: true,
      unreadChannelIds: ['text-1'],
    })),
  };
  show(adapter, undefined, unreadAdapter);
  expect(await screen.findByText('Actividad sin leer')).toBeInTheDocument();
  click('Abrir La Taberna');
  expect(await screen.findByText('Sin leer')).toBeInTheDocument();
  expect(screen.getAllByText('Actividad sin leer')).toHaveLength(1);
  expect(unreadAdapter.readServer).toHaveBeenCalledWith(
    serverDetail.id,
    expect.any(AbortSignal),
  );
});

it('keeps server navigation available when unread state fails and retries', async () => {
  const adapter: ServersAdapter = {
    ...mockServersAdapter,
    list: vi.fn().mockResolvedValue({
      servers: [{ id: serverDetail.id, name: serverDetail.name }],
      nextCursor: null,
    }),
  };
  const readServer = vi
    .fn<UnreadAdapter['readServer']>()
    .mockRejectedValueOnce(new Error('private'))
    .mockResolvedValue({
      serverId: serverDetail.id,
      hasUnread: false,
      unreadChannelIds: [],
    });
  show(adapter, undefined, { readServer });
  expect(
    await screen.findByText('No pudimos consultar la actividad sin leer.'),
  ).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Abrir La Taberna' }),
  ).toBeEnabled();
  click('Reintentar indicadores');
  await waitFor(() => expect(readServer).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(
      screen.queryByText('No pudimos consultar la actividad sin leer.'),
    ).toBeNull(),
  );
});
