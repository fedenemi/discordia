import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setAuthenticatedUser,
  ServerError,
  ChannelMessagesError,
  mockServersAdapter,
  mockChannelMessagesAdapter,
  type ChannelMessagesWithHistoryAdapter,
  type ServerDetail,
  type ServersAdapter,
  type UnreadAdapter,
} from '@discordia/shared';
import { ServersScreen } from './ServersScreen';

const user = { displayName: 'Demo', email: 'demo@example.test' };
const serverDetail: ServerDetail = {
  id: 'server-1',
  name: 'La Taberna',
  canDeleteChannels: true,
  categories: [],
  channels: [
    { id: 'text-1', name: 'general', kind: 'text' as const, version: 1 },
    {
      id: 'voice-1',
      name: 'general-voice',
      kind: 'voice' as const,
      version: 1,
    },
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
  messagesAdapter: ChannelMessagesWithHistoryAdapter = mockChannelMessagesAdapter,
  unreadAdapter?: UnreadAdapter,
) {
  render(
    <ServersScreen
      user={user}
      profile={vi.fn()}
      logout={vi.fn()}
      logoutBusy={false}
      logoutError=""
      refreshSession={vi.fn().mockResolvedValue(undefined)}
      adapter={adapter}
      unreadAdapter={unreadAdapter}
      messagesAdapter={messagesAdapter}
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
      screen.getByRole('heading', { name: 'General' }),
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
    click('← Comunidad');
    await screen.findByRole('heading', { name: 'Comunidad' });
  });

  it('opens voice as an explicit action from the existing channel navigation', async () => {
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      list: vi
        .fn()
        .mockResolvedValue({ servers: [serverDetail], nextCursor: null }),
      open: vi.fn().mockResolvedValue(serverDetail),
    };
    show(adapter);
    click(
      await screen
        .findByRole('button', { name: 'Abrir La Taberna' })
        .then((button) => button.getAttribute('aria-label')!),
    );
    await screen.findByRole('heading', { name: 'La Taberna' });
    click('Abrir canal de voz general-voice');
    expect(
      await screen.findByRole('heading', { name: 'general-voice' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Unirme a voz' }),
    ).toBeInTheDocument();
    click('← La Taberna');
    expect(
      await screen.findByRole('heading', { name: 'La Taberna' }),
    ).toBeInTheDocument();
  });

  it('keeps the draft when the channel denies sending', async () => {
    const server: ServerDetail = {
      id: 'server-1',
      name: 'Servidor',
      categories: [],
      channels: [
        {
          id: 'channel-1',
          name: 'general',
          kind: 'text' as const,
          version: 1,
        },
      ],
    };
    const serversAdapter: ServersAdapter = {
      list: vi.fn().mockResolvedValue({
        servers: [server],
        nextCursor: null,
      }),
      open: vi.fn().mockResolvedValue(server),
      create: vi.fn(),
      createCategory: vi.fn(),
      createChannel: vi.fn(),
      moveChannel: vi.fn(),
      deleteChannel: vi.fn().mockResolvedValue(undefined),
    };
    const messagesAdapter: ChannelMessagesWithHistoryAdapter = {
      loadHistory: async () => ({ messages: [] }),
      async connect(_context, listener) {
        listener.onStatus('connected');
        return {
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
      await screen.findByText('No tenés permiso para usar este canal.'),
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
      screen.getByRole('heading', { name: 'General' }),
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

  it('updates indicators while the server list remains open', async () => {
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      list: vi.fn().mockResolvedValue({
        servers: [{ id: serverDetail.id, name: serverDetail.name }],
        nextCursor: null,
      }),
    };
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockResolvedValueOnce({
        serverId: serverDetail.id,
        hasUnread: false,
        unreadChannelIds: [],
      })
      .mockResolvedValueOnce({
        serverId: serverDetail.id,
        hasUnread: true,
        unreadChannelIds: ['text-1'],
      });
    show(adapter, undefined, { readServer });
    await waitFor(() => expect(readServer).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Actualizar indicadores' }),
      ).toBeEnabled(),
    );
    click('Actualizar indicadores');
    expect(await screen.findByText('Actividad sin leer')).toBeInTheDocument();
    expect(readServer).toHaveBeenCalledTimes(2);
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
      screen.getByRole('heading', { name: 'General' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Eliminar canal de texto general' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: '＋ Crear categoría' }),
    ).toBeNull();
    expect(screen.queryByLabelText('Categoría de general')).toBeNull();
  });

  it('renders General first and preserves category and channel order from Servers', async () => {
    const ordered = {
      ...serverDetail,
      categories: [
        { id: 'category-2', name: 'Proyectos' },
        { id: 'category-1', name: 'Equipo' },
      ],
      channels: [
        {
          id: 'general-voice',
          name: 'Sala general',
          kind: 'voice' as const,
          version: 1,
        },
        {
          id: 'project-2',
          name: 'Entrega',
          kind: 'text' as const,
          categoryId: 'category-2',
          version: 2,
        },
        {
          id: 'project-1',
          name: 'Diseño',
          kind: 'voice' as const,
          categoryId: 'category-2',
          version: 4,
        },
        {
          id: 'team-1',
          name: 'Coordinación',
          kind: 'text' as const,
          categoryId: 'category-1',
          version: 3,
        },
      ],
    };
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      open: vi.fn().mockResolvedValue(ordered),
    };
    window.history.replaceState(null, '', '/home#server/server-1');
    show(adapter);
    await screen.findByRole('heading', { name: 'La Taberna' });

    expect(
      screen
        .getAllByRole('heading', { level: 2 })
        .map((node) => node.textContent),
    ).toEqual(['General', 'Proyectos', 'Equipo']);
    expect(
      screen
        .getAllByRole('button')
        .map((node) => node.getAttribute('aria-label'))
        .filter((label) => label?.startsWith('Abrir canal')),
    ).toEqual([
      'Abrir canal de voz Sala general',
      'Abrir canal Entrega',
      'Abrir canal de voz Diseño',
      'Abrir canal Coordinación',
    ]);
  });

  it('retains category input after failure and refreshes after creation', async () => {
    let current = serverDetail;
    const createCategory = vi
      .fn<ServersAdapter['createCategory']>()
      .mockRejectedValueOnce(
        new ServerError('Ya existe una categoría con ese nombre.'),
      )
      .mockImplementation(async (_serverId, name) => {
        const category = { id: 'category-1', name: name.trim() };
        current = { ...current, categories: [category] };
        return category;
      });
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      open: vi.fn(async () => current),
      createCategory,
    };
    window.history.replaceState(null, '', '/home#server/server-1');
    show(adapter);
    await screen.findByRole('heading', { name: 'La Taberna' });
    click('＋ Crear categoría');
    click('Crear categoría');
    expect(
      screen.getByText('Ingresá un nombre para la categoría.'),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Nombre de la categoría'), {
      target: { value: 'Equipo Creativo' },
    });
    click('Crear categoría');
    expect(
      await screen.findByText('Ya existe una categoría con ese nombre.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Nombre de la categoría')).toHaveValue(
      'Equipo Creativo',
    );
    click('Crear categoría');
    expect(
      await screen.findByText('Categoría Equipo Creativo creada.'),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('heading', { name: 'Equipo Creativo' }),
    ).toBeInTheDocument();
    expect(createCategory).toHaveBeenCalledTimes(2);
    expect(adapter.open).toHaveBeenCalledTimes(2);
  });

  it('moves a channel to a category and back to General using refreshed versions', async () => {
    const category = { id: 'category-1', name: 'Equipo' };
    let current: ServerDetail = {
      ...serverDetail,
      categories: [category],
      channels: [{ ...serverDetail.channels[0], version: 1 }],
    };
    const moveChannel = vi
      .fn<ServersAdapter['moveChannel']>()
      .mockImplementation(async (_serverId, channelId, categoryId, version) => {
        const previous = current.channels.find(
          (channel) => channel.id === channelId,
        )!;
        const moved = {
          id: previous.id,
          name: previous.name,
          kind: previous.kind,
          ...(previous.topic ? { topic: previous.topic } : {}),
          ...(categoryId ? { categoryId } : {}),
          version: version + 1,
        };
        current = { ...current, channels: [moved] };
        return moved;
      });
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      open: vi.fn(async () => current),
      moveChannel,
    };
    window.history.replaceState(null, '', '/home#server/server-1');
    show(adapter);
    await screen.findByRole('heading', { name: 'La Taberna' });

    fireEvent.change(screen.getByLabelText('Categoría de general'), {
      target: { value: category.id },
    });
    await waitFor(() =>
      expect(moveChannel).toHaveBeenLastCalledWith(
        'server-1',
        'text-1',
        category.id,
        1,
      ),
    );
    await waitFor(() => expect(adapter.open).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText('Categoría de general')).toHaveValue(
      category.id,
    );
    expect(
      within(
        screen
          .getByRole('heading', { name: category.name })
          .closest('section')!,
      ).getByText('general'),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Categoría de general'), {
      target: { value: '' },
    });
    await waitFor(() =>
      expect(moveChannel).toHaveBeenLastCalledWith(
        'server-1',
        'text-1',
        null,
        2,
      ),
    );
    await waitFor(() => expect(adapter.open).toHaveBeenCalledTimes(3));
    expect(screen.getByLabelText('Categoría de general')).toHaveValue('');
    expect(
      within(
        screen.getByRole('heading', { name: 'General' }).closest('section')!,
      ).getByText('general'),
    ).toBeInTheDocument();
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
