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
  type ChannelMessagesWithHistoryAdapter,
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
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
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

describe('Optional Web server icon (DIS-265)', () => {
  function service() {
    return {
      ...mockServersAdapter,
      list: vi.fn().mockResolvedValue({ servers: [], nextCursor: null }),
      create: vi.fn().mockResolvedValue(serverDetail),
      open: vi.fn().mockResolvedValue(serverDetail),
    };
  }

  function picker() {
    const button = screen.getByRole('button', { name: 'Elegir imagen' });
    const input = button
      .closest('form')
      ?.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error('The image action must own a file input');
    return input;
  }

  function select(file?: File) {
    click('Elegir imagen');
    fireEvent.change(picker(), { target: { files: file ? [file] : [] } });
  }

  it('previews, replaces, preserves on cancel, removes and releases owned URLs', async () => {
    const create = vi
      .fn()
      .mockReturnValueOnce('blob:first')
      .mockReturnValueOnce('blob:second');
    const revoke = vi.fn();
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = create;
        static revokeObjectURL = revoke;
      },
    );
    const adapter = service();
    show(adapter);
    click('＋ Crear servidor');
    expect(picker().type).toBe('file');
    select(new File(['first'], 'first.png', { type: 'image/png' }));
    expect(document.querySelector('img[src="blob:first"]')).not.toBeNull();
    select();
    expect(document.querySelector('img[src="blob:first"]')).not.toBeNull();
    expect(revoke).not.toHaveBeenCalled();
    select(new File(['second'], 'second.webp', { type: 'image/webp' }));
    expect(revoke).toHaveBeenCalledWith('blob:first');
    expect(document.querySelector('img[src="blob:second"]')).not.toBeNull();
    click('Quitar imagen');
    expect(revoke).toHaveBeenCalledWith('blob:second');
    expect(document.querySelector('img[src^="blob:"]')).toBeNull();
    expect(adapter.create).not.toHaveBeenCalled();
  });

  it('releases a selected preview when leaving the creation form', () => {
    const revoke = vi.fn();
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = vi.fn().mockReturnValue('blob:owned');
        static revokeObjectURL = revoke;
      },
    );
    show(service());
    click('＋ Crear servidor');
    select(new File(['fixture'], 'icon.png', { type: 'image/png' }));
    click('Cancelar');
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:owned');
  });

  it('creates with initials when the image is omitted or removed', async () => {
    const adapter = service();
    show(adapter);
    click('＋ Crear servidor');
    fireEvent.change(screen.getByLabelText('Nombre del servidor'), {
      target: { value: 'La Taberna' },
    });
    expect(screen.getByText('LA')).toBeInTheDocument();
    click('Crear servidor');
    await screen.findByRole('heading', { name: 'La Taberna' });
    expect(adapter.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'La Taberna' }),
    );
    expect(adapter.create.mock.calls[0][0].icon).toBeUndefined();
  });

  it.each([
    new File(['fixture'], 'icon.gif', { type: 'image/gif' }),
    new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'large.png', {
      type: 'image/png',
    }),
  ])(
    'shows safe feedback for an unsupported or oversized selection',
    async (file) => {
      vi.stubGlobal(
        'URL',
        class extends URL {
          static createObjectURL = vi.fn().mockReturnValue('blob:corrected');
          static revokeObjectURL = vi.fn();
        },
      );
      const adapter = service();
      show(adapter);
      click('＋ Crear servidor');
      select(file);
      fireEvent.change(screen.getByLabelText('Nombre del servidor'), {
        target: { value: 'La Taberna' },
      });
      click('Crear servidor');
      expect(
        screen.getAllByRole('alert').some((node) => Boolean(node.textContent)),
      ).toBe(true);
      expect(adapter.create).not.toHaveBeenCalled();

      select(new File(['fixture'], 'corrected.png', { type: 'image/png' }));
      click('Crear servidor');
      await screen.findByRole('heading', { name: 'La Taberna' });
      expect(adapter.create).toHaveBeenCalledOnce();
      expect(adapter.create.mock.calls[0][0].icon).toMatchObject({
        fileName: 'corrected.png',
        mimeType: 'image/png',
      });
    },
  );

  it('allows an iconless creation after explicitly removing a rejected selection', async () => {
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = vi.fn().mockReturnValue('blob:selected');
        static revokeObjectURL = vi.fn();
      },
    );
    const adapter = service();
    show(adapter);
    click('＋ Crear servidor');
    fireEvent.change(screen.getByLabelText('Nombre del servidor'), {
      target: { value: 'La Taberna' },
    });
    select(new File(['fixture'], 'original.png', { type: 'image/png' }));
    select(new File(['fixture'], 'rejected.gif', { type: 'image/gif' }));
    click('Crear servidor');
    expect(adapter.create).not.toHaveBeenCalled();
    click('Descartar selección');
    expect(document.querySelector('img[src^="blob:"]')).toBeNull();
    click('Crear servidor');
    await screen.findByRole('heading', { name: 'La Taberna' });
    expect(adapter.create).toHaveBeenCalledOnce();
    expect(adapter.create.mock.calls[0][0].icon).toBeUndefined();
  });

  it('keeps the preview and safe feedback after upload failure without navigating', async () => {
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = vi.fn().mockReturnValue('blob:retry');
        static revokeObjectURL = vi.fn();
      },
    );
    const adapter = service();
    adapter.create.mockRejectedValueOnce(new Error('private-provider-secret'));
    show(adapter);
    click('＋ Crear servidor');
    fireEvent.change(screen.getByLabelText('Nombre del servidor'), {
      target: { value: 'La Taberna' },
    });
    select(new File(['fixture'], 'icon.png', { type: 'image/png' }));
    click('Crear servidor');
    await screen.findByText(/No pudimos/);
    expect(
      screen.queryByText('private-provider-secret'),
    ).not.toBeInTheDocument();
    expect(document.querySelector('img[src="blob:retry"]')).not.toBeNull();
    expect(
      screen.getByRole('heading', { name: 'Crear servidor' }),
    ).toBeInTheDocument();
  });

  it('renders stored icons in list and detail and falls back to initials on image failure', async () => {
    const iconUrl = 'https://images.example.test/server.png';
    const adapter = service();
    adapter.list.mockResolvedValue({
      servers: [{ ...serverDetail, iconUrl }],
      nextCursor: null,
    });
    adapter.open.mockResolvedValue({ ...serverDetail, iconUrl });
    show(adapter);
    await screen.findByRole('button', { name: 'Abrir La Taberna' });
    const cardImage = document.querySelector(`img[src="${iconUrl}"]`);
    expect(cardImage).not.toBeNull();
    fireEvent.error(cardImage!);
    expect(screen.getByText('LA')).toBeInTheDocument();
    click('Abrir La Taberna');
    await screen.findByRole('heading', { name: 'La Taberna' });
    const detailImage = document.querySelector(`img[src="${iconUrl}"]`);
    expect(detailImage).not.toBeNull();
    fireEvent.error(detailImage!);
    expect(screen.getByText('LA')).toBeInTheDocument();
  });
});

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
    const server = {
      id: 'server-1',
      name: 'Servidor',
      channels: [{ id: 'channel-1', name: 'general', kind: 'text' as const }],
    };
    const serversAdapter: ServersAdapter = {
      list: vi.fn().mockResolvedValue({
        servers: [server],
        nextCursor: null,
      }),
      open: vi.fn().mockResolvedValue(server),
      create: vi.fn(),
      createChannel: vi.fn(),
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
